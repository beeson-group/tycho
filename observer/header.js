const FLAMES = [
  {
    wave: 2.2,
    seconds: 1.6,
    reach: [1.35, -0.7],
    edge: 'M0 40 C8 36 12 14 18 2 C22 18 26 30 34 36 C42 30 46 18 50 12 C54 24 58 34 66 38 C76 34 82 10 90 0 C96 16 100 30 112 36 C122 30 128 20 132 16 C136 26 142 34 152 38 C162 32 168 8 176 4 C182 20 190 32 200 38 C208 38 214 40 220 40 V-194 H0Z',
  },
  {
    wave: 1.7,
    seconds: 1.1,
    reach: [1.3, -0.7],
    edge: 'M0 42 C10 38 16 20 22 10 C28 24 34 34 46 38 C56 32 62 16 70 6 C76 22 84 34 96 40 C106 34 112 22 118 18 C124 28 132 36 144 40 C154 40 162 42 170 42 V-194 H0Z',
  },
];
const LEVELS = [0.5, 0.5583, 0.7056, 0.8528, 1];
const LEVEL_MS = 750;
const REST_MS = 10_000;
const STEP_MS = 50;
const TITLE_STOPS = 25;

const channels = (css) => css.match(/[\d.]+/g).slice(0, 3).map((v) => v / 255);
const luminance = (rgb) =>
  rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, k) => sum + v * [0.2126, 0.7152, 0.0722][k], 0);

const titleGradient = (colormap, ground) => {
  const map = colormap.includes('#') ? colormap.split(' ') : colormap;
  const behind = luminance(channels(ground)) + 0.05;
  const contrast = (t) => (luminance(tycho.colormap(map, t)) + 0.05) / behind;
  const seen = Array.from({ length: 101 }, (_, k) => k / 100).filter((t) => contrast(t) >= 3);
  if (!seen.length) throw new RangeError(`no color of data-colormap has a contrast of 3:1 against the header: ${colormap}`);
  const [low, high] = [seen[0], seen.at(-1)];
  const stops = Array.from({ length: TITLE_STOPS }, (_, k) => tycho.colormapCss(map, low + ((high - low) * k) / (TITLE_STOPS - 1)));
  return `linear-gradient(to right, ${stops.join(', ')})`;
};

const flameEdge = ({ wave, edge }, color) => {
  const width = 100 * wave;
  const tiles = [-width, 0, width].map((x) => `<path transform='translate(${x} 0)' d='${edge}'/>`).join('');
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='240' viewBox='0 -200 ${width} 240'><g fill='${color}'>${tiles}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 0 0 / ${wave}em 2.4em repeat-x`;
};

const cutLetters = (hole, title, fontSize) => {
  const letter = document.createRange();
  const lefts = Array.from(title.data, (_, k) => {
    letter.setStart(title, k);
    letter.setEnd(title, k + 1);
    return letter.getBoundingClientRect().left;
  });
  hole.setAttribute('x', lefts.map((left) => (left - lefts[0]).toFixed(3)).join(' '));
  hole.setAttribute('font-size', fontSize);
};

const startFire = (mark, colormap) => {
  const text = mark.textContent;
  const { color } = getComputedStyle(mark);
  const area = 'x="-10" y="-60" width="400" height="120"';
  const gradient = titleGradient(colormap, getComputedStyle(mark.closest('.observer')).backgroundColor);
  mark.innerHTML = `<span class="observer-fire"><span class="observer-fire-map"></span><span class="observer-flame"></span><span class="observer-flame"></span><svg class="observer-fire-plate" aria-hidden="true"><mask id="observer-title" maskUnits="userSpaceOnUse" ${area}><rect ${area} fill="#fff"/><text y="1" fill="#000"></text></mask><rect ${area} mask="url(#observer-title)"/></svg></span>`;
  const hole = mark.querySelector('mask text');
  hole.textContent = text;
  mark.firstChild.append(text);
  new ResizeObserver(() => cutLetters(hole, mark.firstChild.lastChild, mark.getBoundingClientRect().height)).observe(mark);
  mark.querySelector('.observer-fire-map').style.background = gradient;

  const legs = LEVELS.length - 1;
  const cycle = 2 * legs * LEVEL_MS + REST_MS;
  const fire = [...mark.querySelectorAll('.observer-flame')].flatMap((flame, i) => {
    const { wave, seconds, reach } = FLAMES[i];
    const at = (k) => `translateY(${(reach[0] + (reach[1] - reach[0]) * LEVELS[k]).toFixed(3)}em)`;
    const down = LEVELS.map((_, k) => ({ ms: k * LEVEL_MS, k: legs - k }));
    const up = LEVELS.map((_, k) => ({ ms: legs * LEVEL_MS + REST_MS + k * LEVEL_MS, k }));
    flame.style.background = flameEdge(FLAMES[i], color);
    flame.style.width = `calc(100% + ${wave}em)`;
    flame.style.transform = at(legs);
    const steps = (ms) => `steps(${ms / STEP_MS})`;
    const level = [...down, ...up].map(({ ms, k }) => ({ offset: ms / cycle, transform: at(k), easing: steps(LEVEL_MS) }));
    const flicker = [{ translate: '0 0', easing: steps(1000 * seconds) }, { translate: `${-wave}em 0` }];
    return [
      flame.animate(level, cycle),
      flame.animate(flicker, { duration: 1000 * seconds, iterations: cycle / (1000 * seconds), direction: i ? 'reverse' : 'normal' }),
    ];
  });
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const burn = () => fire.forEach((animation) => (quiet.matches ? animation.cancel() : animation.play()));
  fire[0].onfinish = () => setTimeout(burn, REST_MS);
  for (const animation of fire) animation.currentTime = legs * LEVEL_MS;
  burn();
  quiet.addEventListener('change', burn);
};

const startObserverHeader = () => {
  for (const slot of document.querySelectorAll('[data-observer-icon]')) slot.replaceChildren(tycho.icon(slot.dataset.observerIcon));

  for (const anchor of document.querySelectorAll('.observer-info[data-tip]')) tycho.attachTip(anchor);

  const header = document.querySelector('header.observer');
  const menu = header?.querySelector('.observer-menu');
  const openMenu = (open) => {
    if (!menu) return;
    menu.setAttribute('aria-expanded', String(open));
    header.toggleAttribute('data-open', open);
  };
  menu?.addEventListener('click', () => openMenu(menu.getAttribute('aria-expanded') !== 'true'));
  const links = header?.querySelector('.observer-links');
  const page = links?.querySelector('.observer-page');
  const placePage = () => {
    const collapsed = menu.getClientRects().length > 0;
    if (collapsed === (links.lastElementChild === page)) return;
    if (collapsed) links.append(page);
    else links.querySelector('.observer-tools').after(page);
  };
  if (menu && page?.firstElementChild) {
    placePage();
    addEventListener('resize', placePage);
  }
  header?.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !header.contains(event.relatedTarget)) openMenu(false);
  });
  const more = header?.querySelector('.observer-more');
  const moreButton = more?.querySelector('.observer-more-button');
  const openMore = (open) => {
    if (!moreButton) return;
    moreButton.setAttribute('aria-expanded', String(open));
    more.toggleAttribute('data-open', open);
  };
  moreButton?.addEventListener('click', () => openMore(moreButton.getAttribute('aria-expanded') !== 'true'));
  more?.addEventListener('focusout', (event) => {
    if (event.relatedTarget && !more.contains(event.relatedTarget)) openMore(false);
  });

  document.addEventListener(
    'pointerdown',
    (event) => {
      if (!header?.contains(event.target)) openMenu(false);
      if (!more?.contains(event.target)) openMore(false);
    },
    true,
  );
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (more?.hasAttribute('data-open') && moreButton.getClientRects().length) {
      openMore(false);
      moreButton.focus();
    } else if (header?.hasAttribute('data-open')) {
      openMenu(false);
      menu.focus();
    }
  });

  const mark = header?.querySelector('.observer-mark[data-fire]');
  const { colormap } = document.documentElement.dataset;
  const forced = matchMedia('(forced-colors: active)');
  const light = () => {
    if (forced.matches) forced.addEventListener('change', light, { once: true });
    else startFire(mark, colormap);
  };
  if (colormap && mark?.getClientRects().length) light();
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObserverHeader);
else startObserverHeader();
