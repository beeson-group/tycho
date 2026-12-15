import { always, extract } from '@antithesishq/bombadil';

export * from './fuzz-spec.mjs';

const page = extract((state) => {
  const doc = state.document;
  const viewer = doc.querySelector('tycho-viewer');
  const header = doc.querySelector('header.observer');
  if (!state.window.location.pathname.includes('/solar-system-ephemeris/') || viewer?.state == null || header === null || doc.fullscreenElement !== null)
    return null;
  const [box, top] = [viewer.getBoundingClientRect(), header.getBoundingClientRect().bottom];
  const { innerWidth, innerHeight } = state.window;
  return {
    around: [box.left, box.top - top, innerWidth - box.right, innerHeight - box.bottom].map(Math.round),
    scroll: [doc.documentElement.scrollWidth - innerWidth, doc.documentElement.scrollHeight - innerHeight],
  };
});

export const viewer_fills_the_window_below_the_header = always(
  () => page.current === null || [...page.current.around, ...page.current.scroll].every((gap) => Math.abs(gap) <= 1),
);
