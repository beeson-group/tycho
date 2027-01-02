import type { App } from '../app.ts';
import { button, injectStyle, make, PHONE, wire } from '../ui/dom.ts';
import { icon } from '../ui/icons.ts';
import { isHidden, showPlaces } from '../navigator/navigator.ts';
import { isPoster } from '../poster.ts';

const CSS = `
.beeson-edit-bottom { grid-area: status; position: relative; z-index: 60; display: flex; align-items: center; gap: 6px; height: var(--ed-status-row); padding: 0 6px; box-sizing: border-box; background: var(--ed-bg); border-top: 1px solid var(--ed-line); color: var(--ed-muted); font: 12px/1 var(--ed-font); user-select: none; -webkit-user-select: none; }
.beeson-edit-bottom button { position: relative; flex: none; display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: 24px; height: 24px; padding: 0 7px; box-sizing: border-box; border: 0; border-radius: 6px; background: transparent; color: var(--ed-text); font: inherit; cursor: default; white-space: nowrap; }
.beeson-edit-bottom button[hidden] { display: none; }
.beeson-edit-bottom button:not(:disabled):hover { background: var(--ed-hover); }
.beeson-edit-bottom button:is(.on, [aria-pressed="true"]) { background: var(--ed-pressed); }
.beeson-edit-bottom button:disabled { color: var(--ed-faint); }
.beeson-edit-bottom button:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -1px; }
.beeson-edit-bottom button.dock { width: 30px; padding: 0; color: var(--ed-muted); }
.beeson-edit-bottom button.dock:hover { color: var(--ed-text); }
.beeson-edit-bottom button.dock.waiting { visibility: hidden; }
.beeson-edit-bottom .count { display: inline-grid; white-space: nowrap; color: var(--ed-text); font-variant-numeric: tabular-nums; }
.beeson-edit-bottom .count::after { content: attr(data-texts); height: 0; overflow: hidden; white-space: pre; visibility: hidden; }
.beeson-edit-bottom .gap { flex: 1; }
@media ${PHONE}, (pointer: coarse) { .beeson-edit-bottom button, .beeson-edit-bottom button.dock { min-width: 44px; height: 44px; border-radius: 10px; } }
@media ${PHONE} {
  .beeson-edit-bottom { gap: 0; padding: 0 4px; font-size: 13px; }
  .beeson-edit-bottom > :is(.count, .go, .gap, .mode) { display: none; }
}
@media (max-width: 379.98px) {
  .beeson-edit-bottom button, .beeson-edit-bottom button.dock { min-width: 40px; }
  .beeson-edit-bottom button.insert .label { display: none; }
}
`;

const shown = (n: number, total: number) => `Slide ${n} of ${total}`;
const HIDDEN = 'Hidden slide';
const hiddenPlace = (n: number, total: number) => (n > 1 ? `${HIDDEN}, after slide ${n - 1} of ${total}` : total ? `${HIDDEN}, before slide 1 of ${total}` : `${HIDDEN}, no slide in the show`);

export function install(app: App): void {
  injectStyle('statusbar', CSS);
  const bottom = make('div', 'beeson-edit-bottom beeson-edit-region');
  const prevButton = button('‹', 'Previous slide', 'Previous slide');
  const countEl = make('span', 'count');
  countEl.setAttribute('role', 'group');
  const nextButton = button('›', 'Next slide', 'Next slide');

  const modeButton = button('', 'Flip the slide between dark and light mode, D', 'Flip the mode of the slide');
  modeButton.className = 'mode';
  for (const b of [prevButton, nextButton]) b.className = 'go';
  const moon = icon('contrast', 16);
  moon.classList.add('theme-twin');
  modeButton.append(moon);

  bottom.append(...(isPoster() ? [make('span', 'gap')] : [prevButton, countEl, nextButton, make('span', 'gap'), app.notes.button]), modeButton);
  const fail = (e: unknown) => app.fail(e);
  wire(prevButton, () => app.commands.run('navigate.previous'), fail);
  wire(nextButton, () => app.commands.run('navigate.next'), fail);
  wire(app.notes.button, () => app.commands.run('view.notes'), fail);
  wire(modeButton, () => {
    const r = modeButton.getBoundingClientRect();
    document.querySelector('.theme-switch')?.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  }, fail);

  const count = () => {
    const d = app.deck();
    if (!d) return;
    const slides = [...app.slides().querySelectorAll(':scope > section')];
    const cur = app.current();
    const i = cur ? slides.indexOf(cur) : -1;
    const all = Math.max(slides.length, d.getTotalSlides());
    countEl.dataset.texts = `${shown(all, all).replace(/\d/g, '0')}\n${HIDDEN}`;
    countEl.ariaLabel = null;
    if (i < 0) {
      const top = cur ? slides.findIndex((s) => s.contains(cur)) : -1;
      const before = slides.slice(0, Math.max(top, 0)).filter(isHidden).length;
      countEl.textContent = shown(d.getSlidePastCount() + 1 - before, d.getTotalSlides() - slides.filter(isHidden).length);
      return;
    }
    const n = showPlaces(slides)[i];
    const total = slides.filter((s) => !isHidden(s)).length;
    if (isHidden(slides[i])) countEl.ariaLabel = hiddenPlace(n, total);
    countEl.textContent = countEl.ariaLabel ? HIDDEN : shown(n, total);
  };
  app.listen('slide', count);
  app.listen('history', count);
  app.listen('resize', () => app.stage.live || count());
  document.body.append(bottom);
}
