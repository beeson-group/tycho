import { icon } from '../../../../web/src/runtime/icons.ts';
import { defineSlider, type TychoSliderElement } from '../../../../web/src/runtime/slider.ts';
import { ThemeToggle, storedTheme, type Themed } from '../../../../web/src/runtime/theme-toggle.ts';
import type { Body } from './globe.ts';
import { Orbit, RADIUS, clamp, ease, mix, type Place } from './kepler.ts';
import { Lens, type Seat } from './lens.ts';
import { HOME, MOON, REST, SLOTS, orange, orbits, violet, type Sprite } from './orbits.ts';
import { Source, closed, html, tex } from './source.ts';
import { Steps, rhythm, type Run } from './steps.ts';
import { apart, between, facing } from './turn.ts';
import luna from './luna.webp';
import terrain from './relief.webp';
import earthDay from './earth-day.webp';
import earthRelief from './earth-relief.webp';

declare global {
  interface Window {
    MathJax: {
      startup: { promise: Promise<void>; output: { options: { fontCache: string } } };
      texReset(): void;
      tex2svgPromise(tex: string, options: { display: boolean }): Promise<HTMLElement>;
    };
  }
}
type Deck = {
  availableFragments(): { prev: boolean; next: boolean };
  isFirstSlide(): boolean;
  isLastSlide(): boolean;
  isReady(): boolean;
  getCurrentSlide(): HTMLElement | undefined;
  on(event: string, listener: () => void): void;
};
type Backdrop = { el: HTMLElement; reset(): void; start(): void };
type DeckWindow = Window & { Reveal: Deck; Beeson: { theme: { set(theme: string): void }; backdrops: Backdrop[] } };

const KEY = 'beeson-theme';
const TEMPLATE = `${import.meta.env.BASE_URL}template/`;
const HTML = 1,
  LATEX = 2,
  AGENTS = 3,
  LAST = 4;
const GROUP = [0, 1, 1, 2, 3];
const PUSH = 800,
  FLIGHT = 950,
  SNAP = 8,
  ARRIVAL = 1400;
const FORMULA = '\\frac{\\mathrm{d}A}{\\mathrm{d}t}\n  = \\frac{1}{2} r^2 \\dot{\\theta}';
const STOP = 1 / 3;
const SENTENCE = ['Collaborate with other people', ', and agents,', ' in real time.'];
const root = document.documentElement;
const query = new URLSearchParams(location.search);
const $ = <T extends Element = HTMLElement>(q: string): T => document.querySelector<T>(q)!;
const sheet = $<HTMLLinkElement>('link[rel=stylesheet]');
defineSlider();
if (!sheet.sheet) await new Promise((done) => (sheet.onload = done));

const main = $('main'),
  sky = $('#sky'),
  plate = $<HTMLCanvasElement>('#engraving'),
  gpu = orbits(plate),
  moon = new Image(),
  lamp = { ...REST.moon, power: 0 },
  aim = { ...REST.moon, power: 0 },
  groups = ['#cover', '#sources', '#agents', '#template'].map((q) => $(q)),
  areas = new Orbit($('#areas'), () => wake()),
  lens = new Lens($('#lens'), () => wake()),
  equation = $('#equation'),
  formula = new Source('LaTeX', tex),
  ecc = $<TychoSliderElement>('#ecc'),
  law = $('#law'),
  word = $('#word'),
  frame = $<HTMLIFrameElement>('iframe'),
  back = $<HTMLButtonElement>('#back'),
  forward = $<HTMLButtonElement>('#forward'),
  thumbnails = [...document.querySelectorAll<HTMLButtonElement>('nav button')],
  still = matchMedia('(prefers-reduced-motion: reduce)');
let w = 0,
  h = 0,
  dpr = 1,
  compact = false,
  dark = false,
  slide = -1,
  progress = 0,
  flight: { from: number; to: number; start: number } | null = null,
  last = 0,
  dirty = true,
  raf = 0,
  play = !still.matches,
  earth = 0,
  arrived = 0,
  sent = -1,
  place = home(),
  pointer: { x: number; y: number } | null = null;

type Maps = 'none' | 'asked' | 'here';
const maps: Record<Body, Maps> = { moon: 'none', earth: 'none' },
  held: Record<Body, [number, number]> = { moon: [...HOME.moon], earth: [...HOME.earth] },
  drift = { x: 0, y: 0, at: 0 };
const POLE = 1.48;
async function dress(body: Body) {
  maps[body] = 'asked';
  const { uAlbedo, uEast, uNorth, uHeight } = SLOTS.moon,
    { uDay, uLights, uEast: east, uNorth: north, uWater } = SLOTS.earth,
    sheets: [string, number[]][] =
      body === 'moon'
        ? [[terrain, [uAlbedo, uEast, uNorth, uHeight]]]
        : [
            [earthDay, [uDay]],
            [earthRelief, [uLights, east, north, uWater]],
          ];
  for (const [url, slots] of sheets) {
    const sheet = await createImageBitmap(await (await fetch(url)).blob(), { colorSpaceConversion: 'none' });
    for (const [column, slot] of slots.entries())
      for (let side = 0; side < 6; side++) {
        gpu!.face(slot, side, sheet, column);
        await new Promise((done) => setTimeout(done));
      }
    sheet.close();
  }
  maps[body] = 'here';
  wake(true);
}
const ask = (body: Body) => {
  if (gpu && maps[body] === 'none') dress(body).catch(() => {});
};
moon.onload = async () => {
  gpu?.moon(await createImageBitmap(moon));
  wake(true);
  ask('moon');
};
moon.src = luna;
plate.addEventListener('webglcontextrestored', () => {
  maps.moon = maps.earth = 'none';
  ask('moon');
  wake(true);
});
const shown = (): Body => (maps.earth === 'here' ? areas.body : 'moon');
function turned(body: Body) {
  return maps[body] === 'here' ? between(facing(held[body]), areas.facing, clamp(progress / 0.6)) : facing(HOME[body]);
}

function home(): Place {
  return compact
    ? { unit: Math.min(w / 810, h / 1590), x: w * 0.52, y: h * 0.647 }
    : { unit: Math.min(w / 1490, h / 960, (h * 0.476 - 54) / 398), x: w * 0.751, y: h * 0.476 };
}
const plot = (): Place =>
  compact ? { unit: Math.min(w / 830, h / 1690), x: w * 0.5, y: h * 0.695 } : { unit: Math.min(w / 1520, h / 977), x: w * 0.715, y: h * 0.48 };

function size() {
  w = main.clientWidth;
  h = main.clientHeight;
  compact = w / h < 0.89;
  dpr = Math.min(devicePixelRatio, 2);
  plate.width = Math.round(w * dpr);
  plate.height = Math.round(h * dpr);
  areas.place(plot(), w, h);
  seats();
  formula.fit();
  lens.layout(w, h, compact);
  emboss();
  wake(true);
}

function seats() {
  const { fontSize } = getComputedStyle(law);
  areas.seats = [...law.querySelectorAll('i')].map((seat) => ({
    x: law.offsetLeft + seat.offsetLeft + seat.offsetWidth / 2,
    y: law.offsetTop + seat.offsetTop + seat.offsetHeight / 2,
    unit: parseFloat(fontSize) / 30,
  }));
}
areas.onchange = () => {
  const [first, second] = areas.labels.map((label) => label.cloneNode(true) as HTMLElement),
    equals = document.createElement('span');
  for (const seat of [first, second]) seat?.removeAttribute('style');
  equals.textContent = '=';
  law.replaceChildren(...(first && second ? [first, equals, second] : []));
  seats();
};

function paint() {
  const from = home(),
    to = areas.at,
    { globe, view } = areas,
    center = plot(),
    x = mix(from.x, to.x, progress),
    y = mix(from.y, to.y, progress),
    unit = mix(from.unit, to.unit, progress),
    { style } = areas.host;
  place = { x, y, unit };
  const away = progress < 1,
    level = clamp((progress - 0.6) / 0.4);
  if (gpu && away && sent !== globe.version) {
    sent = globe.version;
    gpu.globe(globe.canvas);
  }
  plate.style.visibility = away ? 'inherit' : 'hidden';
  const turns = { moon: turned('moon'), earth: turned('earth') };
  if (gpu && away)
    gpu.draw({
      ...{
        x: x * dpr,
        y: y * dpr,
        unit: unit * dpr,
        progress,
        eccentricity: areas.eccentricity,
        dark,
        lamp,
        view,
        center: { x: (center.x - to.x) / to.unit, y: (center.y - to.y) / to.unit },
      },
      word: { x: dx * dpr, y: dy * dpr, scale },
      earth: ease(earth),
      turns,
      spun: clamp(apart(facing(HOME.moon), turns.moon) / 0.05),
      lift: flight && lamp.power ? groups[0].getBoundingClientRect().top * dpr : 0,
    });
  else if (!gpu) {
    plate.style.background = `var(--orbits) ${x - 620 * unit}px ${y - 620 * unit}px / ${1240 * unit}px no-repeat`;
    plate.style.opacity = String(1 - progress);
  }
  style.transformOrigin = `${to.x}px ${to.y}px`;
  style.transform = `translate(${x - to.x}px, ${y - to.y}px) scale(${unit / to.unit})`;
  style.opacity = String(level);
}

function wake(full = false) {
  dirty ||= full;
  if (!raf) raf = requestAnimationFrame(tick);
}

function tick(now: number) {
  raf = 0;
  if (document.hidden) return;
  const dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  let busy = false;
  if (flight) {
    flight.start ||= now;
    const t = clamp((now - flight.start) / FLIGHT);
    progress = mix(flight.from, flight.to, ease(t));
    if (t === 1) flight = null;
    dirty = busy = true;
  }
  if (lamp.x !== aim.x || lamp.y !== aim.y || lamp.power !== aim.power) {
    follow(dt);
    dirty = busy = true;
  }
  if (areas.body === 'earth') ask('earth');
  const whole = Number(shown() === 'earth');
  if (earth !== whole) {
    if (!aim.power) Object.assign(aim, rest());
    earth = progress === 1 || still.matches ? whole : clamp(earth + Math.sign(whole - earth) * (dt / 0.7));
    dirty = busy = true;
  }
  if (!turning && (drift.x || drift.y)) {
    spin(held[shown()], drift.x * dt, drift.y * dt);
    const slower = Math.hypot(drift.x, drift.y) < 0.02 ? 0 : Math.exp(-2.4 * dt);
    drift.x *= slower;
    drift.y *= slower;
    dirty = busy = true;
  }
  const bare = gpu !== null && progress < 1;
  if (progress <= 0.6) areas.fan = Number(still.matches);
  if (areas.bare !== bare || (bare && dirty && progress > 0.6)) {
    areas.bare = bare;
    areas.redraw();
  }
  areas.girth = mix(MOON / areas.view.near, RADIUS, gpu ? progress : 1);
  areas.playing = play && progress > 0.6 && sky.classList.contains('shown');
  busy = areas.frame(dt, dark) || busy;
  if (dirty) paint();
  dirty = false;
  busy = lens.frame(dt) || busy;
  if (busy) wake();
  else last = 0;
}

function follow(dt: number) {
  const close = Math.hypot(aim.x - lamp.x, aim.y - lamp.y) < 0.002 && Math.abs(aim.power - lamp.power) < 0.002,
    near = close ? 1 : 1 - Math.exp(-(aim.power ? mix(4, 13, lamp.power) : 3.2) * dt);
  lamp.x = mix(lamp.x, aim.x, near);
  lamp.y = mix(lamp.y, aim.y, near);
  lamp.power = close ? aim.power : mix(lamp.power, aim.power, 1 - Math.exp(-4.5 * dt));
}
const reach = (ev: { clientX: number; clientY: number }) => ({
  x: (ev.clientX - place.x) / (MOON * place.unit),
  y: (ev.clientY - place.y) / (MOON * place.unit),
});
function shine(ev: PointerEvent) {
  if (slide || flight || still.matches || drag || turning || maps.moon !== 'here') return;
  Object.assign(aim, reach(ev), { power: 1 });
  wake();
}
const rest = () => REST[shown()];
function dim() {
  if (drag || !aim.power) return;
  Object.assign(aim, rest(), { power: 0 });
  wake();
}
addEventListener('pointermove', (ev) => ev.pointerType !== 'touch' && shine(ev), { passive: true });
root.addEventListener('pointerleave', (ev) => ev.pointerType !== 'touch' && dim());

const stages: (Steps | undefined)[] = [
  undefined,
  new Steps($('#html'), [
    (run) => run.wait(FLIGHT + 950),
    async (run, show) => {
      show($('#html p'));
      await run.wait(1900);
    },
    async (run, show) => {
      show($('#controls'));
      await run.wait(500);
      await run.tween(3400, (t) => taken || eccentricity(0.57 + 0.14 * Math.sin(2 * Math.PI * ease(t))));
    },
  ]),
  new Steps($('#latex'), [
    async (run, show) => {
      await run.wait(1100);
      await run.until(mathjax().catch(() => {}));
      show(equation, $('#tex'));
      await run.wait(450);
      await type(run, formula, FORMULA);
      formula.show(FORMULA);
      render();
      if (!frame.src) openDeck();
    },
  ]),
  new Steps(groups[2], [
    async (run, show) => {
      const p = $('#together p'),
        text = SENTENCE[0] + SENTENCE[2],
        typed = rhythm(text);
      await run.wait(PUSH + 100);
      show(p);
      author('coauthor');
      await run.wait(300);
      await run.tween(2200, (t) => p.replaceChildren(text.slice(0, typed(t)), caret()));
      await run.wait(500);
      p.replaceChildren(text);
      author('');
      await run.wait(1400);
    },
    async (run) => {
      const p = $('#together p'),
        typed = rhythm(SENTENCE[1]);
      author('claude');
      p.replaceChildren(SENTENCE[0], caret(), SENTENCE[2]);
      await run.wait(700);
      await run.tween(1000, (t) => p.replaceChildren(SENTENCE[0] + SENTENCE[1].slice(0, typed(t)), caret(), SENTENCE[2]));
      await run.wait(600);
      p.replaceChildren(SENTENCE.join(''));
      author('');
      await run.wait(1500);
    },
    async (run, show) => {
      show(lens.el);
      lens.layout(w, h, compact);
      if (!run.done) {
        const from = $('#together').getBoundingClientRect();
        lens.open('claude', { x: from.left + from.width * 0.7, y: from.top + from.height / 2 });
        watch();
      }
      await run.wait(1000);
      await edit(run, 'data-view="', '2d', '3d');
      await run.wait(1500);
      await edit(run, 'data-orbit="', 'moon', 'earth');
      await run.wait(500);
      lens.close();
      figure.mark(null);
      await run.wait(1200);
      if (!pointer) watch();
      lens.open('you', pointer ?? lens.center);
    },
  ]),
  undefined,
];

let taken = false;
function eccentricity(e: number) {
  areas.host.dataset.eccentricity = e.toFixed(4);
  areas.read();
  dial();
  wake(true);
}
function dial() {
  ecc.value = areas.eccentricity;
}
ecc.stops = [{ value: 0.0167, label: 'Earth', at: STOP }];
ecc.addEventListener('input', () => {
  taken = true;
  stages[HTML]!.settle();
  eccentricity(ecc.value);
});
ecc.addEventListener('pointerdown', () => stages[HTML]!.settle());

function player() {
  $('#play').setAttribute('aria-label', play ? 'Pause' : 'Play');
  $('#play').replaceChildren(icon(play ? 'pause' : 'play'));
  wake();
}
$('#play').onclick = () => {
  play = !play;
  player();
};

async function type(run: Run, source: Source, text: string) {
  const typed = rhythm(text);
  let shown = -1;
  await run.tween(2600, (t) => {
    const length = typed(t);
    if (length === shown) return;
    shown = length;
    source.show(text.slice(0, length));
    source.mark(t < 1 ? length : null);
    render();
  });
}

const caret = () => Object.assign(document.createElement('s'), { ariaHidden: 'true' });
function author(name: '' | 'coauthor' | 'claude') {
  $('#together').dataset.by = name;
}

const INLINE = ['em', 'strong', 'b', 'i', 'u', 's', 'sub', 'sup', 'br'];
const SIGNS: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: '\u00a0' };
function element(name: string, attributes: string) {
  const el = document.createElement(name);
  for (const [, key, value] of attributes.matchAll(/(class|data-[a-z]+)="([^"]*)"/g)) el.setAttribute(key, value);
  return el;
}
function parsed(text: string, tag: string): HTMLElement | null {
  let root: HTMLElement | null = null,
    at: Element | null = null;
  for (const [, slash, written = '', attributes, words] of text.matchAll(/<(\/?)([a-z]\w*)([^>]*)>|([^<]+|<)/gi)) {
    const name = written.toLowerCase();
    if (!at) {
      if (name === tag && !slash) at = root = element(tag, attributes);
    } else if (words) at.append(words.replace(/&(\w+);/g, (sign, key) => SIGNS[key] ?? sign));
    else if (slash && name === tag) break;
    else if (INLINE.includes(name)) {
      if (slash) at = at.closest(name)?.parentElement ?? at;
      else {
        const el = element(name, attributes);
        at.append(el);
        if (name !== 'br') at = el;
      }
    }
  }
  return root;
}
function source(label: string, tag: string, text: string, seat: () => Seat, apply: (written: HTMLElement) => void) {
  const code = new Source(label, html);
  code.show(text);
  code.onedit = (now) => {
    const written = parsed(now, tag);
    if (written) apply(written);
    wake();
  };
  lens.add(code, seat);
  return code;
}
const title = $('#agents h2'),
  sentence = $('#together p');
const measure = () => (compact ? Math.min(0.0205 * w, 0.0102 * h) : Math.min(0.01 * w, 0.016 * h));
const letters = () => ({ font: 1.6 * measure(), row: 3.1 * measure() });
const upon = (el: HTMLElement) => (): Seat => {
  const box = el.getBoundingClientRect();
  return { box, x: box.left, y: box.top, ...letters() };
};
source('HTML of the title', 'h2', '<h2>Designed around<br>\n  agents</h2>', upon(title), (now) => title.replaceChildren(...now.childNodes));
source('HTML of the text', 'p', '<p>Collaborate with other people,\n  and agents, in real time.</p>', upon(sentence), (now) =>
  sentence.replaceChildren(...now.childNodes),
);
const figure = source(
  'HTML of the diagram',
  'figure',
  '<figure data-orbit="moon"\n        data-view="2d"\n        data-eccentricity="0.57">\n  <i class="violet">A<sub>1</sub></i>\n  <i class="orange">A<sub>2</sub></i>\n</figure>',
  () => {
    const center = plot(),
      { left, top } = groups[2].getBoundingClientRect(),
      half = Math.min(410 * center.unit, compact ? w / 2 - 4 : w - center.x),
      from = Math.max(center.y - half, compact ? 0 : h * 0.118),
      start = Math.max(center.x - half, compact ? 0 : title.offsetLeft + 42 * measure()),
      box = new DOMRect(left + start, top + from, center.x + half - start, center.y + half - from);
    return { box, x: box.x + measure(), y: box.y + 0.6 * measure(), ...letters() };
  },
  (now) => {
    const { orbit = '', view = '', eccentricity: e = '' } = now.dataset;
    Object.assign(areas.host.dataset, { orbit, view, eccentricity: e });
    areas.host.querySelectorAll('i').forEach((label) => label.remove());
    areas.host.append(...now.querySelectorAll('i'));
    areas.read();
    dial();
    if (still.matches) areas.settle();
  },
);
function watch() {
  const at = lens.spot(figure.area, figure.value.indexOf('\n'));
  if (!at) return;
  const right = innerWidth - 12 - $('#lens .flag').offsetWidth - 0.84 * lens.radius;
  lens.to(Math.min(at.x - (compact ? 0.1 : 0.35) * lens.radius, right), at.y + (compact ? -0.05 : 0.5) * lens.radius);
}

async function edit(run: Run, after: string, was: string, now: string) {
  const at = figure.value.indexOf(after + was) + after.length;
  if (at < after.length) return;
  figure.mark(at + was.length);
  await run.wait(700);
  for (let n = was.length; n; n--) {
    figure.replace(at + n - 1, at + n, '');
    figure.mark(at + n - 1);
    await run.wait(90);
  }
  await run.wait(200);
  for (let n = 0; n < now.length; n++) {
    figure.replace(at + n, at + n, now[n]);
    figure.mark(at + n + 1);
    await run.wait(120);
  }
}
let leaving: ReturnType<typeof setTimeout> | undefined;
function go(to: number) {
  to = clamp(to, 0, LAST);
  if (to === slide) return;
  const from = slide,
    was = GROUP[from] ?? 0,
    group = GROUP[to],
    above = Math.min(group, 1);
  if (group === was) stages[from]?.settle();
  slide = to;
  arrived = performance.now();
  if (to) dim();
  drift.x = drift.y = 0;
  if (from === LAST) rouse(false);
  thumbnails.forEach((button, i) => button.setAttribute('aria-current', String(i === to)));
  main.dataset.slide = String(to);
  groups.forEach((el, i) => {
    el.dataset.at = String(Math.sign(i - group));
    el.classList.toggle('shown', i === group || i === was);
    el.inert = i !== group;
  });
  sky.dataset.at = group > 2 ? '-1' : '0';
  sky.classList.toggle('shown', group < 3 || was < 3);
  if (to === HTML || to === LATEX) groups[1].dataset.face = to === LATEX ? 'latex' : 'html';
  if (to && to !== LAST) areas.docked = to === LATEX;
  law.classList.toggle('docked', to === LATEX);
  if (to === AGENTS && Number(/data-eccentricity="([^"]*)/.exec(figure.value)?.[1]) !== ecc.value)
    figure.show(figure.value.replace(/(data-eccentricity=")[^"]*/, `$1${Number(ecc.value.toFixed(4))}`));
  $('#html').inert = to !== HTML;
  $('#latex').inert = to !== LATEX;
  if (group < 3) {
    if (from < 0 || was > 2 || still.matches) {
      progress = above;
      flight = null;
      areas.land();
    } else if (progress !== above) flight = { from: progress, to: above, start: 0 };
  }
  $<HTMLOutputElement>('#number').value = `0${to + 1}`;
  $<HTMLButtonElement>('#prev').disabled = !to;
  $<HTMLButtonElement>('#next').disabled = to === LAST;
  if (still.matches) stages[to]?.settle();
  else void stages[to]?.start();
  if (to !== LAST && document.activeElement === frame) window.focus();
  if (to !== AGENTS) lens.held && (document.activeElement as HTMLElement).blur();
  clearTimeout(leaving);
  leaving = setTimeout(
    () => {
      groups.forEach((el, i) => el.classList.toggle('shown', i === group));
      sky.classList.toggle('shown', group < 3);
      wake();
      stages.forEach((stage, i) => i !== slide && i <= Math.max(from, slide) && stage?.settle());
      if (slide >= AGENTS && !frame.src) openDeck();
      if (slide === LAST) rouse(true);
    },
    still.matches ? 0 : PUSH + 60,
  );
  wake(true);
}

const showing = () => slide === AGENTS && !stages[AGENTS]!.complete;
const typing = (target: EventTarget | null) => target instanceof Element && target.matches('textarea, input');
function next() {
  if (slide === LAST) return step('next');
  if (!stages[slide]?.press()) go(slide + 1);
}
function previous() {
  if (slide === LAST && !back.disabled) step('prev');
  else go(slide - 1);
}
addEventListener('keydown', (ev) => {
  if (ev.defaultPrevented || typing(ev.target) || ev.composedPath().includes(ecc) || ev.metaKey || ev.altKey || ev.ctrlKey) return;
  const act = {
    ArrowRight: next,
    ArrowLeft: previous,
    ArrowDown: () => (slide === LAST ? undefined : next()),
    ArrowUp: () => go(slide - 1),
    PageDown: next,
    PageUp: previous,
    Home: () => go(0),
    End: () => go(LAST),
    ' ': ev.target instanceof HTMLButtonElement ? undefined : next,
  }[ev.key];
  if (!act) return;
  ev.preventDefault();
  if (!ev.repeat && !(showing() && performance.now() - arrived < ARRIVAL)) act();
});
$('.mark').onclick = (ev) => {
  ev.preventDefault();
  go(0);
};
thumbnails.forEach((button, i) => (button.onclick = () => go(i)));
$('#prev').onclick = () => go(slide - 1);
$('#scrollcue').onclick = () => go(1);
$('#next').onclick = () => (slide === LAST ? undefined : next());

let wheel = { at: -1e9, size: 0, sum: 0, armed: true, went: -1e9 };
function onwheel(ev: WheelEvent) {
  if (ev.ctrlKey || ev.defaultPrevented) return;
  ev.preventDefault();
  const now = performance.now(),
    turn = ev.deltaY * (ev.deltaMode === 1 ? 30 : ev.deltaMode === 2 ? h : 1),
    strength = Math.abs(turn),
    fresh = now - wheel.at > 160,
    pushed = now - wheel.went > 450 && strength > wheel.size * 1.5 + 6,
    steady = now - wheel.went > PUSH + 100 && strength >= 60 && strength >= wheel.size;
  if (fresh || pushed || steady) {
    wheel.armed = true;
    if (!showing() || now - wheel.at > 700) wheel.sum = 0;
  }
  wheel.at = now;
  wheel.size = fresh ? strength : mix(wheel.size, strength, 0.5);
  if (!wheel.armed || (showing() && now - arrived < ARRIVAL)) return;
  wheel.sum = turn * wheel.sum < 0 ? turn : wheel.sum + turn;
  if (Math.abs(wheel.sum) < (showing() ? 280 : 10)) return;
  wheel = { at: now, size: strength, sum: 0, armed: false, went: now };
  go(slide + Math.sign(turn));
}
addEventListener('wheel', onwheel, { passive: false });

type Point = { x: number; y: number };
let swipe: Point | null = null,
  lighting = false,
  holding = false;
const begin = (ev: PointerEvent) => {
  swipe = ev.pointerType === 'mouse' || typing(ev.target) || word.contains(ev.target as Node) || !ev.isPrimary ? null : { x: ev.clientX, y: ev.clientY };
  holding = swipe !== null && holdable(ev);
  if (!swipe || slide) return;
  lighting = onball(ev, 1.2);
  if (!lighting) dim();
};
const swiped = (ev: PointerEvent) => {
  if (!swipe) return;
  const mx = ev.clientX - swipe.x,
    my = ev.clientY - swipe.y;
  if (holding && Math.max(Math.abs(mx), Math.abs(my)) > 8) {
    holding = false;
    if (Math.abs(mx) > Math.abs(my)) {
      grip(ev, swipe);
      swipe = null;
      return;
    }
  }
  if (Math.hypot(mx, my) < (showing() ? 110 : 36)) return;
  swipe = null;
  if (lighting && Math.abs(mx) > Math.abs(my)) return;
  lighting = false;
  go(slide - Math.sign(Math.abs(my) >= Math.abs(mx) ? my : mx));
};
main.addEventListener('pointerdown', begin);
main.addEventListener('pointermove', swiped);
for (const name of ['pointerup', 'pointercancel'] as const)
  main.addEventListener(name, (ev) => {
    if (lighting && swipe && name === 'pointerup') shine(ev);
    swipe = null;
    lighting = false;
  });

type Hold = { x: number; y: number; angles: [number, number] };
let steering = false,
  turning: Hold | null = null;
const steered = () => (slide === HTML || slide === LATEX) && !flight;
const onball = (ev: PointerEvent, share = 1) => {
  const { x, y } = reach(ev);
  return Math.hypot(x, y) < share;
};
const holdable = (ev: PointerEvent) =>
  slide ? steered() && areas.steerable && areas.within(ev.clientX, ev.clientY) : !flight && maps[shown()] === 'here' && onball(ev);
const grip = (ev: PointerEvent, from: Point = { x: ev.clientX, y: ev.clientY }) => {
  turning = { ...from, angles: slide ? areas.angles : [...held[shown()]] };
  Object.assign(drift, { x: 0, y: 0, at: ev.timeStamp });
  sky.style.cursor = 'grabbing';
  sky.setPointerCapture(ev.pointerId);
};
function spin(globe: [number, number], x: number, y: number) {
  globe[0] -= x;
  globe[1] = clamp(globe[1] + y, -POLE, POLE);
}
function roll({ x, y, angles }: Hold, ev: PointerEvent) {
  const globe = held[shown()],
    radius = MOON * place.unit,
    [longitude, latitude] = globe,
    since = Math.max(1, ev.timeStamp - drift.at) / 1000,
    share = 1 - Math.exp(-since / 0.04);
  globe.splice(0, 2, ...angles);
  spin(globe, (ev.clientX - x) / (radius * Math.max(0.5, Math.cos(angles[1]))), (ev.clientY - y) / radius);
  drift.x = mix(drift.x, (longitude - globe[0]) / since, share);
  drift.y = mix(drift.y, (globe[1] - latitude) / since, share);
  drift.at = ev.timeStamp;
  wake(true);
}
sky.onpointerdown = (ev) => {
  if (!slide && ev.pointerType === 'mouse' && ev.button === 0 && holdable(ev)) grip(ev);
  if (!steered()) return;
  const mouse = ev.pointerType === 'mouse';
  steering = areas.distance(ev.clientX, ev.clientY) < (mouse ? 40 : 56) * Math.max(0.6, areas.at.unit);
  if (!steering && !(mouse && holdable(ev))) return;
  ev.stopPropagation();
  if (steering) {
    areas.held = true;
    sky.setPointerCapture(ev.pointerId);
  } else grip(ev);
};
sky.onpointermove = (ev) => {
  if (steering) areas.take(ev.clientX, ev.clientY);
  else if (turning && !slide) roll(turning, ev);
  else if (turning) areas.orbit(turning.angles, ev.clientX - turning.x, ev.clientY - turning.y);
  else sky.style.cursor = holdable(ev) || (steered() && areas.distance(ev.clientX, ev.clientY) < 40 * areas.at.unit) ? 'grab' : '';
};
sky.onlostpointercapture = (ev) => {
  steering = areas.held = false;
  turning = null;
  sky.style.cursor = '';
  if (still.matches || ev.timeStamp - drift.at > 60) drift.x = drift.y = 0;
  wake();
};

let touched: { x: number; y: number; dx: number; dy: number; moved: boolean } | null = null,
  written = 0;
const outside = (target: EventTarget | null) => target instanceof Element && target.closest('header, footer') !== null;
addEventListener(
  'pointermove',
  (ev) => {
    const at = { x: ev.clientX, y: ev.clientY };
    if (ev.pointerType === 'mouse') pointer = at;
    if (slide !== AGENTS) return;
    if (touched) {
      const mx = at.x - touched.x,
        my = at.y - touched.y;
      touched.moved ||= Math.hypot(mx, my) > 6;
      if (!touched.moved) return;
      lens.to(at.x + touched.dx, at.y + touched.dy);
    } else if (ev.pointerType === 'mouse' && stages[AGENTS]!.complete) {
      if (lens.held && (lens.covers(at.x, at.y) || performance.now() - written < 1500)) return;
      if (lens.held) (document.activeElement as HTMLElement).blur();
      if (outside(ev.target)) lens.close();
      else lens.open('you', at);
    }
  },
  { passive: true },
);
groups[2].addEventListener('pointerdown', (ev) => {
  const at = { x: ev.clientX, y: ev.clientY };
  if (lens.owner !== 'you') return;
  const mouse = ev.pointerType === 'mouse',
    grabbed = lens.covers(at.x, at.y);
  if (!mouse && !grabbed) return;
  ev.preventDefault();
  ev.stopPropagation();
  groups[2].setPointerCapture(ev.pointerId);
  const center = lens.center;
  touched = {
    ...at,
    dx: mouse ? 0 : center.x - at.x,
    dy: mouse ? 0 : center.y - at.y,
    moved: false,
  };
});
groups[2].addEventListener('pointerup', (ev) => {
  if (touched && !touched.moved) {
    lens.write(ev.clientX, ev.clientY);
    written = performance.now();
  } else if (!touched && lens.owner === 'you' && swipe) lens.to(ev.clientX, ev.clientY);
});
for (const name of ['pointerup', 'pointercancel'] as const)
  groups[2].addEventListener(name, () => {
    touched = null;
  });
groups[2].addEventListener('input', (ev) => {
  written = performance.now();
  lens.layout(w, h, compact);
  lens.follow(ev.target as Element);
});
groups[2].addEventListener('focusin', (ev) => {
  const at = lens.spot(ev.target as Element);
  if (at && !lens.covers(at.x, at.y)) lens.open('you', at);
});
addEventListener('keydown', (ev) => ev.key === 'Escape' && (document.activeElement as HTMLElement | null)?.blur());

const intro = $('.intro'),
  actions = $('.actions'),
  present = $('#present'),
  guides = [$('#guide-x'), $('#guide-y')];
let drag: { x: number; y: number; dx: number; dy: number; scale: number; resize: boolean; vertical: number; side: number } | null = null,
  dx = 0,
  dy = 0,
  scale = 1;
function snapped(...pairs: [number[], number[]][]) {
  let best = { gap: SNAP + 0.01, by: 0, line: null as number | null };
  for (const [edges, lines] of pairs)
    for (const edge of edges) for (const line of lines) if (Math.abs(line - edge) < best.gap) best = { gap: Math.abs(line - edge), by: line - edge, line };
  return best;
}
let seated = true,
  felt = true;
function arrive(now: boolean) {
  if (now && !seated) felt = navigator.vibrate?.(10) ?? true;
  seated = now;
}
function move(resize = false, snap = false) {
  const left = intro.offsetLeft + word.offsetLeft,
    top = intro.getBoundingClientRect().top + word.offsetTop,
    wide = word.offsetWidth,
    tall = word.offsetHeight,
    cx = left + wide / 2,
    cy = top + tall / 2,
    room = actions.getBoundingClientRect().top - top - 10;
  scale = clamp(scale, 0.6, Math.min(1.47, (w - 28) / wide, room / tall));
  if (resize) dy = clamp(dy, ((scale - 1) * tall) / 2, room - ((1 + scale) * tall) / 2);
  const shown = [false, false];
  if (snap) {
    if (Math.abs(dx) <= SNAP && Math.abs(dy) <= SNAP) dx = dy = 0;
    arrive(!dx && !dy);
    const first = present.getBoundingClientRect(),
      button = actions.getBoundingClientRect(),
      a = (wide * scale) / 2,
      b = (tall * scale) / 2,
      x = snapped(
        [
          [cx + dx - a, cx + dx + a],
          [left, left + wide, first.left, first.right, button.left, button.right],
        ],
        [[cx + dx], [cx, (first.left + first.right) / 2, w / 2]],
      ),
      y = snapped(
        [
          [cy + dy - b, cy + dy + b],
          [top, top + tall, button.top, button.bottom],
        ],
        [[cy + dy], [cy, h / 2]],
      );
    dx += x.by;
    dy += y.by;
    if (x.line !== null) guides[0].style.transform = `translateX(${x.line}px)`;
    if (y.line !== null) guides[1].style.transform = `translateY(${y.line}px)`;
    shown[0] = x.line !== null;
    shown[1] = y.line !== null;
  }
  guides.forEach((guide, i) => (guide.hidden = !shown[i]));
  const a = (wide * scale) / 2 + 12,
    b = (tall * scale) / 2 + 12;
  dx = clamp(dx, a - cx, w - a - cx);
  dy = clamp(dy, b - cy + h * 0.1, h * 0.87 - b - cy);
  word.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
  if (lamp.power) wake(true);
}
const SPREAD = 72,
  DENSITY = 0.5;
function emboss() {
  if (!gpu) return;
  const cover = groups[0].getBoundingClientRect(),
    image = document.createElement('canvas'),
    ink = image.getContext('2d')!,
    lines = [
      { box: present.getBoundingClientRect(), text: present.firstChild, shrink: 1 },
      { box: word.getBoundingClientRect(), text: word.firstChild, shrink: 1 / scale },
      { box: $('#login').getBoundingClientRect(), text: null, shrink: 1 },
    ];
  let top = 0;
  const sprites: Sprite[] = lines.map(({ box, shrink }, i) => {
    const width = box.width * shrink + 2 * SPREAD,
      height = box.height * shrink + 2 * SPREAD,
      sprite = {
        x: (box.left + box.width / 2 - cover.left - (i === 1 ? dx : 0)) * dpr,
        y: (box.top + box.height / 2 - cover.top - (i === 1 ? dy : 0)) * dpr,
        width: width * dpr,
        height: height * dpr,
        top: top * dpr,
      };
    top += height;
    return sprite;
  });
  image.width = Math.ceil(Math.max(...sprites.map(({ width }) => width / dpr)) * DENSITY);
  image.height = Math.ceil(top * DENSITY);
  ink.fillRect(0, 0, image.width, image.height);
  ink.globalCompositeOperation = 'lighter';
  const aside = 2 * image.width,
    { unit } = home();
  for (const [color, blur] of [
    ['#f00', 0.009],
    ['#0f0', 0.034],
  ] as const) {
    ink.shadowColor = color;
    ink.shadowBlur = Math.min(blur * 1000 * unit, SPREAD * 0.8) * DENSITY;
    ink.shadowOffsetX = aside;
    lines.forEach(({ box, text, shrink }, i) => {
      ink.setTransform(DENSITY, 0, 0, DENSITY, SPREAD * DENSITY - aside, (sprites[i].top / dpr + SPREAD) * DENSITY);
      if (!text) {
        ink.beginPath();
        ink.roundRect(0, 0, box.width, box.height, 6);
        ink.fill();
        return;
      }
      const { fontStyle, fontWeight, fontSize, fontFamily } = getComputedStyle(text.parentElement!),
        range = document.createRange();
      ink.font = `${fontStyle} ${fontWeight} ${fontSize} ${fontFamily}`;
      [...text.textContent!].forEach((letter, at) => {
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        const seat = range.getBoundingClientRect();
        ink.fillText(letter, (seat.left - box.left) * shrink, (seat.top - box.top) * shrink + ink.measureText(letter).fontBoundingBoxAscent);
      });
    });
  }
  gpu.halo({ image, density: DENSITY / dpr, sprites });
}
word.onmousedown = (ev) => ev.preventDefault();
word.onpointerdown = (ev) => {
  const b = word.getBoundingClientRect();
  drag = {
    x: ev.clientX,
    y: ev.clientY,
    dx,
    dy,
    scale,
    resize: ev.target !== word,
    vertical: ev.clientY < b.top + b.height / 2 ? -1 : 1,
    side: ev.clientX < b.left + b.width / 2 ? -1 : 1,
  };
  word.setPointerCapture(ev.pointerId);
};
word.onpointermove = (ev) => {
  if (!drag) return;
  const mx = ev.clientX - drag.x;
  if (drag.resize) {
    const my = (ev.clientY - drag.y) * drag.vertical;
    scale = drag.scale + (Math.abs(mx) >= Math.abs(my) ? (mx * drag.side * 2) / word.offsetWidth : my / word.offsetHeight);
    if (Math.abs(scale - 1) < 0.025) scale = 1;
    dx = drag.dx;
    dy = drag.dy;
  } else {
    dx = drag.dx + mx;
    dy = drag.dy + ev.clientY - drag.y;
  }
  move(drag.resize, !drag.resize && !ev.metaKey && !ev.ctrlKey);
};
word.onlostpointercapture = () => {
  drag = null;
  if (seated && !felt) navigator.vibrate(10);
  felt = true;
  for (const guide of guides) guide.hidden = true;
};
word.ondblclick = () => {
  dx = dy = 0;
  scale = 1;
  move();
};
word.onkeydown = (ev) => {
  if (!/^Arrow|^[-+=]$/.test(ev.key)) return;
  ev.preventDefault();
  dx += ev.key === 'ArrowRight' ? 8 : ev.key === 'ArrowLeft' ? -8 : 0;
  dy += ev.key === 'ArrowDown' ? 8 : ev.key === 'ArrowUp' ? -8 : 0;
  if ('+-='.includes(ev.key)) scale += ev.key === '-' ? -0.05 : 0.05;
  move('+-='.includes(ev.key));
};

let jax: Promise<void> | undefined,
  version = 0;
function script(src: string) {
  return new Promise<unknown>((yes, no) => {
    const el = document.createElement('script');
    el.onload = yes;
    el.onerror = no;
    el.src = src;
    document.head.append(el);
  });
}
function mathjax() {
  jax ??= script(TEMPLATE + 'tex.js')
    .then(() => script(TEMPLATE + 'theme/mathjax-config.js'))
    .then(() => script(TEMPLATE + 'theme/vendor/mathjax/tex-svg.js'))
    .then(() => window.MathJax.startup.promise)
    .then(() => {
      window.MathJax.startup.output.options.fontCache = 'local';
    });
  return jax;
}
async function render() {
  const id = ++version,
    text = formula.value;
  try {
    await mathjax();
    if (id !== version) return;
    window.MathJax.texReset();
    const node = await window.MathJax.tex2svgPromise(closed(text), { display: true });
    if (id !== version) return;
    node.removeAttribute('tabindex');
    node.inert = true;
    if (text.trim() === '\\' || node.querySelector('[data-mjx-error], [data-mml-node="mtext"][fill="red"], [data-mml-node="merror"]')) throw Error();
    const svg = node.querySelector('svg')!;
    svg.setAttribute('preserveAspectRatio', 'xMinYMid meet');
    svg.style.width = svg.getAttribute('width')!;
    svg.style.height = svg.getAttribute('height')!;
    equation.replaceChildren(node);
    formula.area.removeAttribute('aria-invalid');
  } catch {
    if (id === version) formula.area.setAttribute('aria-invalid', 'true');
  }
}
formula.onedit = render;
formula.area.addEventListener('focus', () => stages[LATEX]!.settle());
$('#tex').append(formula.box);

const deckWindow = () => frame.contentWindow as DeckWindow;
const step = (method: 'next' | 'prev') => frame.src && deckWindow().postMessage(JSON.stringify({ method }), '*');
const waiting = new Map<number, FrameRequestCallback>();
let awake = false,
  gated = false,
  traced = false,
  ticket = 0;
function gate(view: Window) {
  const ask = view.requestAnimationFrame.bind(view),
    cancel = view.cancelAnimationFrame.bind(view);
  waiting.clear();
  view.requestAnimationFrame = (callback) => {
    if (awake) return ask(callback);
    waiting.set(--ticket, callback);
    return ticket;
  };
  view.cancelAnimationFrame = (id) => (id < 0 ? void waiting.delete(id) : cancel(id));
  gated = true;
  if (awake) rouse(true);
  else if (!traced) for (const backdrop of backdrops()) backdrop.reset();
}
function backdrops() {
  const { Reveal, Beeson } = deckWindow();
  return Beeson.backdrops.filter(({ el }) => Reveal.getCurrentSlide()?.contains(el));
}
function rouse(now: boolean) {
  awake = now;
  if (!now || !gated) return;
  for (const [id, callback] of waiting)
    deckWindow().requestAnimationFrame((time) => {
      if (waiting.delete(id)) callback(time);
    });
  if (traced) return;
  traced = true;
  for (const backdrop of backdrops()) {
    backdrop.reset();
    backdrop.start();
  }
}
function openDeck() {
  gated = false;
  frame.src = `${TEMPLATE}index.html?theme=${root.dataset.theme}`;
}
frame.onload = () => {
  const deck = deckWindow().Reveal;
  function boundaries() {
    const fragments = deck.availableFragments();
    back.disabled = deck.isFirstSlide() && !fragments.prev;
    forward.disabled = deck.isLastSlide() && !fragments.next;
  }
  for (const event of ['slidechanged', 'fragmentshown', 'fragmenthidden']) deck.on(event, boundaries);
  const ready = () => {
    boundaries();
    gate(deckWindow());
  };
  if (deck.isReady()) ready();
  else deck.on('ready', ready);
  deck.on('slidechanged', () => {
    const scene = deck.getCurrentSlide()?.querySelector<HTMLElement & { seek(t: number): void; play(): void }>('tycho-viewer');
    scene?.seek?.(0);
    scene?.play?.();
  });
  deckWindow().addEventListener('wheel', onwheel, { passive: false });
  frame.classList.add('ready');
};
forward.onclick = () => step('next');
back.onclick = () => step('prev');

function theme() {
  dark = root.dataset.theme === 'dark';
  if (frame.src)
    try {
      deckWindow().Beeson.theme.set(root.dataset.theme!);
    } catch {
      openDeck();
    }
  const shades = [0, 0.5, 1];
  ecc.colormap = { name: [...shades.map((t) => violet(t, dark)), ...shades.map((t) => orange(t, dark))].map(hex) };
  paint();
  areas.redraw();
}
const hex = (color: number[]) =>
  `#${color
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
const themed: Themed = {
  key: KEY,
  now: () => (root.dataset.theme === 'light' ? 'light' : 'dark'),
  show(name) {
    root.dataset.theme = name;
    theme();
  },
  still: () => still.matches,
};
const toggle = new ThemeToggle(themed);
toggle.button.classList.add('theme-switch');
$('.bar').prepend(toggle.button);
matchMedia('(prefers-color-scheme: light)').addEventListener('change', (ev) => {
  if (storedTheme(KEY)) return;
  themed.show(ev.matches ? 'light' : 'dark');
  toggle.label();
});
document.addEventListener('visibilitychange', () => wake(true));
addEventListener('resize', () => {
  size();
  move(true);
});

const message = $<HTMLOutputElement>('#message');
const invite = query.get('invite')?.trim();
if (invite) {
  message.value = 'You are invited. Sign in with GitHub to accept.';
  $<HTMLAnchorElement>('#login').search = `?invite=${encodeURIComponent(invite)}`;
}
const failure = query.get('error');
if (failure) message.value = failure;
const talk = /^#\/project\/(.+)/.exec(location.hash)?.[1];
if (typeof BroadcastChannel === 'function')
  new BroadcastChannel('tycho-talk-account').onmessage = ({ data }) => data && location.replace(talk ? `/project/${talk}` : '/');

areas.seen = true;
areas.onchange();
size();
theme();
go(0);
player();
document.fonts.ready.then(size);
still.onchange = () => {
  play = !still.matches;
  if (still.matches) {
    dim();
    areas.settle();
  }
  player();
};
