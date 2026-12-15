(() => {
  const LIVE_TIMEOUT_MS = 20000;
  const stage = document.querySelector('.pv-stage');
  const tiles = [...document.querySelectorAll('.tiles .pv')];
  if (stage === null) return;
  let playing = null;
  let run = null;

  const pill = (pv) => pv.querySelector('.pv-pill');
  const say = (pv, word) => {
    pill(pv).lastElementChild.textContent = word;
  };
  const staged = () => getComputedStyle(stage).display !== 'none';

  function fit(pv) {
    const frame = pv.querySelector('iframe');
    if (frame !== null) frame.style.transform = `scale(${pv.clientWidth / frame.offsetWidth})`;
  }
  const resized = new ResizeObserver((entries) => {
    for (const entry of entries) fit(entry.target);
  });

  function stop() {
    const pv = playing;
    if (pv === null) return;
    playing = null;
    run.abort();
    resized.unobserve(pv);
    pv.querySelector('iframe, video')?.remove();
    pv.classList.remove('loading', 'playing');
    say(pv, 'Play');
    pill(pv).setAttribute('aria-pressed', 'false');
  }

  function live(pv, signal) {
    const frame = document.createElement('iframe');
    frame.title = `${pv.dataset.name}, preview`;
    frame.tabIndex = -1;
    const heard = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${pv.dataset.live} did not start within ${LIVE_TIMEOUT_MS / 1000} s`)), LIVE_TIMEOUT_MS);
      signal.addEventListener('abort', () => clearTimeout(timer));
      addEventListener(
        'message',
        (event) => {
          if (event.source !== frame.contentWindow || event.data?.tycho !== 'preview') return;
          clearTimeout(timer);
          resolve(frame);
        },
        { signal },
      );
    });
    frame.src = pv.dataset.live;
    pv.querySelector('.pv-still').after(frame);
    fit(pv);
    resized.observe(pv);
    return heard;
  }

  async function video(pv) {
    const film = document.createElement('video');
    film.muted = true;
    film.loop = true;
    film.playsInline = true;
    film.setAttribute('aria-hidden', 'true');
    film.src = pv.dataset.video;
    pv.querySelector('.pv-still').after(film);
    await film.play();
    return film;
  }

  async function start(pv) {
    stop();
    playing = pv;
    const mine = (run = new AbortController());
    pv.classList.add('loading');
    say(pv, 'Loading');
    pill(pv).setAttribute('aria-pressed', 'true');
    try {
      const shown = await (pv.dataset.live ? live(pv, mine.signal) : video(pv));
      if (mine.signal.aborted) return;
      shown.classList.add('on');
      pv.classList.replace('loading', 'playing');
      say(pv, 'Stop');
    } catch (error) {
      if (mine.signal.aborted) return;
      console.warn(error);
      stop();
      say(pv, 'Failed');
    }
  }

  const toggle = (pv) => (playing === pv ? stop() : start(pv));

  function choose(from) {
    const tile = from.closest('.tile');
    if (tile.classList.contains('chosen')) return toggle(stage);
    stop();
    for (const name of ['tool', 'name', 'live', 'video']) {
      if (from.dataset[name] === undefined) delete stage.dataset[name];
      else stage.dataset[name] = from.dataset[name];
    }
    stage.querySelector('.pv-still').src = from.querySelector('.pv-still').src;
    pill(stage).setAttribute('aria-label', pill(from).getAttribute('aria-label'));
    for (const pv of tiles) pv.closest('.tile').classList.toggle('chosen', pv === from);
    start(stage);
  }

  const unseen = new IntersectionObserver((entries) => {
    for (const entry of entries) if (!entry.isIntersecting && entry.target === playing) stop();
  });
  for (const pv of [stage, ...tiles]) {
    const pressed = () => (pv !== stage && staged() ? choose(pv) : toggle(pv));
    pv.querySelector('.pv-cover').addEventListener('click', pressed);
    pill(pv).addEventListener('click', pressed);
    unseen.observe(pv);
  }
  tiles[0]?.closest('.tile').classList.add('chosen');
  addEventListener('keydown', (event) => {
    if (event.key === 'Escape') stop();
  });
})();
