{
  history.replaceState(null, '', location.search === '?theme=light' ? '?theme=light' : '?theme=dark');
  Document.prototype.startViewTransition = undefined;
  Element.prototype.requestFullscreen = async () => {};
  const ask = requestAnimationFrame.bind(window),
    cancel = cancelAnimationFrame.bind(window),
    waiting = new Map(),
    tell = (message) => parent.postMessage(message, '*');
  const later = { tycho: 'theme/vendor/tycho/tycho.js', mathjaxConfig: 'theme/mathjax-config.js', mathjax: 'theme/vendor/mathjax/tex-svg.js', rest: [] },
    queue = [];
  let calm = crossOriginIsolated,
    awake = parent === window,
    traced = awake,
    ticket = 0;
  window.requestAnimationFrame = (callback) => {
    if (awake) return ask(callback);
    waiting.set(--ticket, callback);
    return ticket;
  };
  window.cancelAnimationFrame = (id) => (id < 0 ? void waiting.delete(id) : cancel(id));
  const ready = () => (calm || awake ? Promise.resolve() : new Promise((done) => queue.push(done))),
    pause = () => {
      document.dispatchEvent(new CustomEvent('beeson:show', { detail: { open: !calm && !awake } }));
      if (calm || awake) for (const done of queue.splice(0)) done();
    },
    load = async (src) => {
      await ready();
      await new Promise((done) => document.head.append(Object.assign(document.createElement('script'), { src, onload: done, onerror: done })));
    };
  window.startDeck = async () => {
    const parts = ['theme/vendor/reveal/reveal.js', 'theme/vendor/reveal/highlight.js', 'theme/beeson.js'];
    if (crossOriginIsolated) parts.unshift(later.mathjaxConfig, later.mathjax, later.tycho);
    else window.__slidesDefer = later;
    for (const src of parts) await load(src);
    pause();
    await ready();
    const prepared = new Promise((done) => document.addEventListener(crossOriginIsolated ? 'beeson:math-ready' : 'beeson:ready', done, { once: true }));
    await Beeson.start({});
    tell({ shown: true });
    if (!crossOriginIsolated) {
      await load(later.tycho);
      await ready();
      Beeson.warm(ready);
    }
    await prepared;
    tell({ prepared: true });
  };
  addEventListener('message', ({ source, data }) => {
    if (source !== parent) return;
    if (typeof data?.calm === 'boolean' && !crossOriginIsolated) {
      calm = data.calm;
      pause();
    }
    if (!data?.theme) return;
    if (window.Beeson) Beeson.theme.set(data.theme);
    else history.replaceState(null, '', `?theme=${data.theme}`);
    awake = data.awake;
    pause();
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
  let touch = null,
    taken = false;
  addEventListener(
    'pointerdown',
    (ev) => {
      touch = ev.pointerType === 'mouse' || !ev.isPrimary || ev.target.closest('[data-prevent-swipe]') ? null : ev;
      if (ev.isPrimary) taken = false;
    },
    true,
  );
  addEventListener(
    'pointermove',
    (ev) => {
      const x = touch && ev.clientX - touch.clientX,
        y = touch && ev.clientY - touch.clientY;
      if (Math.hypot(x, y) >= 36) {
        touch = null;
        taken = Math.abs(y) > Math.abs(x);
        if (taken) tell({ swipe: y });
      }
      if (taken && ev.pointerType !== 'mouse') ev.stopImmediatePropagation();
    },
    true,
  );
}
