{
  history.replaceState(null, '', location.search === '?theme=light' ? '?theme=light' : '?theme=dark');
  Document.prototype.startViewTransition = undefined;
  Element.prototype.requestFullscreen = async () => {};
  const ask = requestAnimationFrame.bind(window),
    cancel = cancelAnimationFrame.bind(window),
    waiting = new Map(),
    tell = (message) => parent.postMessage(message, '*');
  let awake = parent === window,
    traced = awake,
    ticket = 0;
  window.requestAnimationFrame = (callback) => {
    if (awake) return ask(callback);
    waiting.set(--ticket, callback);
    return ticket;
  };
  window.cancelAnimationFrame = (id) => (id < 0 ? void waiting.delete(id) : cancel(id));
  addEventListener('message', ({ source, data }) => {
    if (source !== parent || !data?.theme) return;
    if (window.Beeson) Beeson.theme.set(data.theme);
    else history.replaceState(null, '', `?theme=${data.theme}`);
    awake = data.awake;
    if (!awake) return;
    for (const [id, callback] of waiting) ask((time) => waiting.delete(id) && callback(time));
    if (traced || !window.Reveal?.isReady()) return;
    traced = true;
    for (const backdrop of window.Beeson?.backdrops ?? [])
      if (Reveal.getCurrentSlide()?.contains(backdrop.el)) {
        backdrop.reset();
        backdrop.start();
      }
  });
  addEventListener('ready', () => (traced ||= awake));
  for (const type of ['ready', 'slidechanged', 'fragmentshown', 'fragmenthidden'])
    addEventListener(type, () => {
      const { prev, next } = Reveal.availableFragments();
      tell({ ends: [Reveal.isFirstSlide() && !prev, Reveal.isLastSlide() && !next] });
    });
  addEventListener('keydown', (ev) => ev.key.toLowerCase() === 'e' && ev.stopPropagation(), true);
  addEventListener(
    'wheel',
    (ev) => {
      if (ev.ctrlKey || ev.defaultPrevented) return;
      ev.preventDefault();
      tell({ wheel: { deltaY: ev.deltaY, deltaMode: ev.deltaMode } });
    },
    { passive: false },
  );
}
