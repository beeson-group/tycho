import { ThemeToggle, storedTheme, type Themed } from '../../../../web/src/runtime/theme-toggle.ts';
import luna from './luna.webp';

type Agent = { getHighEntropyValues(hints: string[]): Promise<{ architecture?: string }> };
declare global {
  interface Navigator {
    userAgentData?: Agent;
  }
  interface Window {
    MathJax: {
      startup: { promise: Promise<void>; output: { options: { fontCache: string } } };
      texReset(): void;
      tex2svgPromise(tex: string, options: { display: boolean }): Promise<HTMLElement>;
    };
  }
}
type Color = string;
type Deck = {
  availableFragments(): { prev: boolean; next: boolean };
  isFirstSlide(): boolean;
  isLastSlide(): boolean;
  isReady(): boolean;
  on(event: string, listener: () => void): void;
};
type DeckWindow = Window & { Reveal: Deck; Beeson: { theme: { set(theme: string): void } } };

const KEY = 'beeson-theme';
const TEMPLATE = '/landing/template/';
const RELEASE = 'https://github.com/beeson-group/tycho-talk/releases/latest/download/tycho-talk-';
const root = document.documentElement;
const query = new URLSearchParams(location.search);
const $ = <T extends Element = HTMLElement>(q: string): T => document.querySelector<T>(q)!;
const sheet = $<HTMLLinkElement>('link[rel=stylesheet]');
if (!sheet.sheet) await new Promise((done) => (sheet.onload = done));
const main = $('main'),
  sky = $('#sky'),
  moon = new Image(),
  plate = $<HTMLCanvasElement>('#engraving'),
  overlay = $<HTMLCanvasElement>('#motion'),
  still = matchMedia('(prefers-reduced-motion: reduce)');
let w = 0,
  h = 0,
  dpr = 1,
  unit = 1,
  x = 0,
  y = 0,
  compact = false,
  dark = false,
  c: CanvasRenderingContext2D,
  m: CanvasRenderingContext2D,
  slide = 0,
  progress = 0,
  presenting = 0,
  tilt = 0,
  goal = 0,
  age = 0,
  last = 0,
  dirty = true,
  raf = 0,
  play = !still.matches,
  e = 0.57;
const pi = Math.PI,
  tau = 2 * pi,
  sin = Math.sin,
  cos = Math.cos,
  clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v)),
  mix = (a: number, b: number, t: number) => a + (b - a) * t;
const tone = (a: Color, b: Color): Color => (dark ? b : a);
moon.onload = () => wake(true);
moon.src = luna;
function size() {
  w = main.clientWidth;
  h = main.clientHeight;
  compact = w / h < 0.89;
  dpr = Math.min(devicePixelRatio, 2);
  for (const canvas of [plate, overlay]) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  c = plate.getContext('2d')!;
  m = overlay.getContext('2d')!;
  wake(true);
}
function reset(ctx: CanvasRenderingContext2D) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.translate(x, y);
  ctx.scale(unit, unit);
}
function circle(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, ink: Color) {
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, tau);
  ctx.fill();
}
function globe(r: number) {
  c.save();
  c.beginPath();
  c.arc(0, 0, r, 0, tau);
  c.clip();
  c.fillStyle = '#17141b';
  c.fillRect(-r, -r, r * 2, r * 2);
  if (moon.naturalWidth) c.drawImage(moon, -r, -r, 2 * r, 2 * r);
  c.restore();
}
function stroke(ctx: CanvasRenderingContext2D, color: Color, width: number, alpha = 1) {
  const opacity = ctx.globalAlpha;
  ctx.globalAlpha *= alpha;
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.globalAlpha = opacity;
}
function ell(a: number, b: number, rot: number, color: Color, width: number, alpha = 1, start = 0, end = tau, dx = 0, dy = 0) {
  c.beginPath();
  c.ellipse(dx, dy, a, b, rot, start, end);
  stroke(c, color, width, alpha);
}
function star(px: number, py: number, r: number, color: Color) {
  c.save();
  c.translate(px, py);
  c.beginPath();
  for (let j = 0; j < 4; j++) {
    c.moveTo(0, -r);
    c.quadraticCurveTo(0, 0, r * 0.86, 0);
    c.lineTo(0, 0);
    c.fillStyle = color;
    c.fill();
    c.rotate(pi / 2);
  }
  c.restore();
}
function dust() {
  let seed = 545;
  function rand() {
    return (seed = (seed * 16807) % 2147483647) / 2147483647;
  }
  const ink = tone('#372744', '#fff4e5');
  for (let i = 0; i < 430; i++) {
    let a = rand() * tau,
      r = 210 + rand() * 380,
      px = r * cos(a),
      py = r * sin(a);
    if (px < -315 && Math.abs(py) < 220) continue;
    c.globalAlpha = (0.15 + rand() * 0.56) * (1 - progress);
    circle(c, px, py, rand() * 1.03 + 0.33, ink);
  }
  c.globalAlpha = 1;
  for (let [px, py, r] of [
    [-284, -237, 10],
    [302, 176, 8],
    [-150, 318, 6],
    [236, -295, 5],
    [-362, 103, 5],
    [119, 251, 11],
    [-55, -345, 5],
  ])
    star(px, py, r, ink);
}
function projectedOrbit(a: number, b: number, angle: number) {
  const f = progress,
    dist = -326 * e * f;
  return [mix(a, 326, f), mix(b, 326 * Math.sqrt(1 - e * e), f), mix(angle, -0.29, f), dist * cos(0.29), -dist * sin(0.29)];
}
function ribbon(a: number, b: number, angle: number, color: Color, width: number, alpha: number, start: number, end: number) {
  const [rx, ry, rotation, cx, cy] = projectedOrbit(a, b, angle);
  ell(rx, ry, rotation, color, width, alpha * (1 - progress * progress), start, end, cx, cy);
}
function rollAngle() {
  return tilt * 0.11 + clamp(dx / w, -0.12, 0.12) * 0.8;
}
function orangeOrbit(t: number): [number, number, number] {
  return [568 - 248 * t, 104 - 62 * t + tilt * 23, -0.48 + 0.53 * (t - 0.5) + rollAngle()];
}
function halo() {
  const ink = tone('#241f2a', '#f9edd6');
  c.setLineDash([2, 6]);
  if (progress < 0.3) {
    ell(311, 311, 0, ink, 0.8, 0.43);
    ell(442, 442, 0, ink, 0.65, 0.32);
    c.setLineDash([]);
    ell(243, 243, 0, ink, 0.6, 0.26);
    for (let i = 0; i < 180; i++) {
      const a = (i * tau) / 180;
      if (sin(a * 3) < 0.18) continue;
      const r = i % 5 ? 4 : 10;
      c.beginPath();
      c.moveTo(320 * cos(a), 320 * sin(a));
      c.lineTo((320 + r) * cos(a), (320 + r) * sin(a));
      stroke(c, ink, 0.75, i % 5 ? 0.34 : 0.74);
    }
    for (let a of [-2.11, 0.19, 2.04]) circle(c, 311 * cos(a), 311 * sin(a), 2.7, ink);
  }
  c.setLineDash([]);
  const roll = rollAngle();
  for (let i = 0; i < 70; i++) {
    let t = i / 69;
    const angle = -1.33 + 0.98 * t + roll;
    ribbon(
      371 + 39 * cos(t * pi),
      157 - 91 * t,
      angle,
      tone('hsl(' + (255 + 48 * t) + ' 62% 44%)', 'hsl(' + (257 + 50 * t) + ' 97% 74%)'),
      0.93,
      0.48,
      pi,
      tau,
    );
  }
  const fan = (start: number, end: number) => {
    for (let i = 0; i <= 94; i++) {
      const t = i / 94,
        [a, b, rot] = orangeOrbit(t);
      let hue = 12 + 22 * t;
      ribbon(
        a,
        b,
        rot,
        tone('hsl(' + hue + ' 96% ' + (48 - 4 * t) + '%)', 'hsl(' + hue + ' 100% ' + (54 + 16 * t) + '%)'),
        i == 0 ? 1.7 : 1,
        i == 0 ? 1 : 0.69,
        start,
        end,
      );
    }
  };
  fan(pi, tau);
  globe(mix(169, 47, progress));
  for (let i = 0; i < 70; i++) {
    const t = i / 69;
    ribbon(
      371 + 39 * cos(t * pi),
      157 - 91 * t,
      -1.33 + 0.98 * t + roll,
      tone('hsl(' + (255 + 48 * t) + ' 62% 44%)', 'hsl(' + (257 + 50 * t) + ' 97% 74%)'),
      0.93,
      0.6,
      0,
      pi,
    );
  }
  fan(0, pi);
}
function orbiter() {
  const [a, b, r, cx, cy] = projectedOrbit(...orangeOrbit(0)),
    t = 2.33 + age * 0.24;
  const px = cx + a * cos(t) * cos(r) - b * sin(t) * sin(r),
    py = cy + a * cos(t) * sin(r) + b * sin(t) * cos(r);
  circle(m, px, py, 9, tone('#faf8f2', '#121016'));
  circle(m, px, py, 6.5, tone('#e13e13', '#ff8452'));
}
const ecc = $<HTMLInputElement>('#ecc'),
  glass = $('#glass'),
  frame = $<HTMLIFrameElement>('iframe'),
  back = $<HTMLButtonElement>('#back'),
  forward = $<HTMLButtonElement>('#forward'),
  latex = $<HTMLTextAreaElement>('#latex'),
  word = $('#word'),
  buttons = [...document.querySelectorAll<HTMLButtonElement>('nav button')];
let two = false,
  phase = 0,
  edited = false,
  ready = false,
  timer: ReturnType<typeof setTimeout> | undefined,
  range = 0.43;
function orbit(M: number): [number, number] {
  let E = M;
  for (let i = 0; i < 7; i++) E -= (E - e * sin(E) - M) / (1 - e * cos(E));
  return [326 * (cos(E) - e), 326 * Math.sqrt(1 - e * e) * sin(E)];
}
function sector(center: number, color: Color, label: string) {
  c.beginPath();
  c.moveTo(0, 0);
  for (let i = 0; i <= 80; i++) c.lineTo(...orbit(center + range * (i / 40 - 1)));
  c.closePath();
  c.fillStyle = color;
  c.save();
  c.globalAlpha *= 0.2;
  c.fill();
  c.restore();
  stroke(c, color, 1.6);
  for (let i = -36; i <= 36; i++) {
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(...orbit(center + (i * range) / 37));
    stroke(c, color, 0.65, 0.6);
  }
  let [u, v] = orbit(center);
  c.save();
  c.translate(u + (center === 0 ? 34 : -34), v);
  c.rotate(0.29);
  c.fillStyle = color;
  c.textAlign = 'center';
  c.font = 'italic 30px Roman, serif';
  c.fillText(label, 0, 9);
  c.restore();
}
function science() {
  c.save();
  c.rotate(-0.29);
  const ink = tone('#30253e', '#f7f3ef');
  c.setLineDash([3, 7]);
  c.beginPath();
  c.moveTo(-326 * (1 + e), 0);
  c.lineTo(326 * (1 - e), 0);
  stroke(c, ink, 1, 0.65);
  c.setLineDash([]);
  ell(326, 326 * Math.sqrt(1 - e * e), 0, ink, 1.6, 1, 0, tau, -326 * e);
  const π = pi,
    violet = tone('#6944c5', '#b997ff'),
    orange = tone('#de470b', '#ff8849');
  sector(π, violet, 'A₁');
  if (slide !== 1 || two) sector(0, orange, 'A₂');
  for (let j = 0; j < 48; j++) circle(c, ...orbit((j * tau) / 48), j % 6 ? 1.8 : 3.5, ink);
  c.restore();
  if (progress === 1) globe(47);
}
function satellite(opacity = 1) {
  m.save();
  m.rotate(-0.29);
  const color = tone('#dc400b', '#ff793e');
  for (let j = 45; j > 0; j--) {
    m.globalAlpha = opacity * (1 - j / 45);
    circle(m, ...orbit(phase - 0.003 * j), 3.6, color);
  }
  m.globalAlpha = opacity;
  circle(m, ...orbit(phase), 12, tone('#faf6f0', '#18141a'));
  circle(m, ...orbit(phase), 8, color);
  m.restore();
}
function paint() {
  dark = root.dataset.theme === 'dark';
  const home = compact ? Math.min(w / 810, h / 1590) : Math.min(w / 1490, h / 960, (h * 0.476 - 54) / 398);
  const plotScale = compact ? mix(Math.min(w / 910, h / 2080), Math.min(w / 830, h / 1690), presenting) : Math.min(w / 1520, h / 977);
  unit = mix(home, plotScale, progress);
  x = mix(compact ? w * 0.52 : w * 0.751, (compact ? w * mix(0.56, 0.5, presenting) : w * 0.715) + 326 * e * plotScale * cos(0.29), progress);
  y = mix(compact ? h * 0.647 : h * 0.476, (compact ? h * mix(0.705, 0.566, presenting) : h * 0.48) - 326 * e * plotScale * sin(0.29), progress);
  reset(c);
  reset(m);
  if (progress < 1) {
    if (progress < 0.35) dust();
    halo();
  }
  if (progress > 0.6) {
    c.save();
    c.globalAlpha = clamp((progress - 0.6) / 0.4);
    science();
    c.restore();
  }
  if (slide === 2) {
    const grip = $('#grip ellipse');
    const radius = 326 * unit;
    grip.setAttribute('rx', String(radius));
    grip.setAttribute('ry', String(radius * Math.sqrt(1 - e * e)));
    grip.setAttribute('transform', 'translate(' + x + ' ' + y + ') rotate(' + (-0.29 * 180) / pi + ') translate(' + -e * radius + ' 0)');
  }
  moving();
}
function moving() {
  if (progress < 0.2) {
    m.globalAlpha = 1 - progress * 5;
    orbiter();
    m.globalAlpha = 1;
  }
  if (progress > 0.6) satellite(clamp((progress - 0.6) / 0.4));
}
function wake(full = false) {
  dirty ||= full;
  if (!raf) raf = requestAnimationFrame(tick);
}
function tick(now: number) {
  raf = 0;
  let dt = last ? Math.min(0.05, (now - last) / 1000) : 0;
  last = now;
  if (slide === 3 || document.hidden) return;
  if (Math.abs(tilt - goal) > 0.001) {
    tilt += (goal - tilt) * 0.09;
    dirty = true;
  }
  if (!still.matches) age += dt;
  if (slide === 2 && play) phase = (phase + (dt * tau) / 10) % tau;
  if (dirty) {
    paint();
    dirty = false;
  } else {
    reset(m);
    moving();
  }
  if ((slide === 0 && !still.matches) || (slide === 2 && play) || Math.abs(tilt - goal) > 0.001) wake();
}
function go(n: number) {
  n = clamp(n, 0, 3);
  scrollTo({ top: n * $('#scroll i').offsetHeight, behavior: still.matches || Math.abs(slide - n) > 1 ? 'instant' : 'smooth' });
}
function speak() {
  if (edited) return;
  edited = true;
  const s = $('#sentence'),
    sentence = s.textContent ?? '';
  const code = $('pre'),
    rows = ['<i>&lt;script&gt;</i>', '  sector(π, <strong>violet</strong>, "A₁")', '  sector(0, <strong>orange</strong>, "A₂")', '<i>&lt;/script&gt;</i>'];
  const t = performance.now();
  function replay(now: number) {
    const f = still.matches || slide !== 1 ? 1 : clamp((now - t) / 1520);
    s.textContent = sentence.slice(0, Math.max(1, Math.ceil(sentence.length * f)));
    if (f > 0.55 && !two) {
      two = true;
      wake(true);
    }
    code.innerHTML = rows.filter((_, i) => i !== 2 || f > 0.55).join('\n');
    if (f < 1) requestAnimationFrame(replay);
  }
  requestAnimationFrame(replay);
}
function syncSlide() {
  const offset = scrollY / $('#scroll i').getBoundingClientRect().height,
    n = clamp(Math.round(offset), 0, 3);
  const position = still.matches ? n : offset;
  progress = clamp(position);
  presenting = clamp(position - 1);
  glass.style.opacity = String(clamp((0.5 - Math.abs(position - 1)) * 3));
  if (progress > 0.993) progress = 1;
  if (progress < 0.007) progress = 0;
  if (slide !== n || !ready) {
    ready = true;
    slide = n;
    main.dataset.slide = String(n);
    $('#cover').inert = n !== 0;
    $('#lecture').inert = n !== 1 && n !== 2;
    $('#last').inert = n !== 3;
    buttons.forEach((b, i) => b.setAttribute('aria-current', String(i === n)));
    $<HTMLOutputElement>('#number').value = '0' + (n + 1);
    $<HTMLButtonElement>('#prev').disabled = !n;
    $<HTMLButtonElement>('#next').disabled = n === 3;
    if (n === 1) {
      centerLens();
      speak();
    }
    if (n !== 3 && document.activeElement === frame) focus();
    if (n === 3 && !frame.src) openDeck();
    if (n === 1 || n === 2) latexReady();
  }
  wake(true);
}
addEventListener('scroll', syncSlide, { passive: true });
buttons.forEach((b, i) => (b.onclick = () => go(i)));
$('.mark').onclick = (ev) => {
  ev.preventDefault();
  go(0);
};
$('#prev').onclick = () => go(slide - 1);
$('#scrollcue').onclick = $('#next').onclick = () => go(slide + 1);
addEventListener('keydown', (ev) => {
  if ((ev.target as Element).matches('input,textarea,#word') || ev.metaKey || ev.altKey || ev.ctrlKey) return;
  if (['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'PageUp', 'PageDown'].includes(ev.key)) {
    ev.preventDefault();
    go(slide + (/Left|Up/.test(ev.key) ? -1 : 1));
  }
});
function player() {
  $('#play').setAttribute('aria-label', play ? 'Pause' : 'Play');
  $('#play path').setAttribute('d', play ? 'M7 5v14M17 5v14' : 'M6 4l13 8-13 8Z');
  wake(true);
}
$('#play').onclick = () => {
  play = !play;
  player();
};
ecc.oninput = () => {
  e = Number(ecc.value) / 100;
  $<HTMLOutputElement>('#val').value = e.toFixed(2);
  ecc.setAttribute('aria-valuetext', e.toFixed(2));
  wake(true);
};
function lens(px: number, py: number) {
  const r = glass.offsetWidth / 2;
  glass.style.left = clamp(px, compact ? r + 8 : w * 0.46 + r, w - r - 8) + 'px';
  const above = compact ? $('.notes').offsetTop + $('.notes').offsetHeight + 12 : h * 0.1;
  glass.style.top = clamp(py, above + r, $('footer').getBoundingClientRect().top - r - 9) + 'px';
}
function centerLens() {
  lens(w * (compact ? 0.23 : 0.65), h * (compact ? 0.54 : 0.39));
}
function pointer(ev: PointerEvent) {
  if (!slide && !still.matches) goal = clamp((ev.clientY / h - 0.5) * 1.8, -1, 1);
  if (slide === 1 && ev.clientX > (compact ? 0 : w * 0.4)) lens(ev.clientX, ev.clientY);
  if (slide === 2 && ev.buttons && (compact ? ev.clientY > h * 0.33 : ev.clientX > w * 0.45)) {
    const u = (ev.clientX - x) / unit,
      v = (ev.clientY - y) / unit;
    const E = Math.atan2((u * sin(0.29) + v * cos(0.29)) / Math.sqrt(1 - e * e), u * cos(0.29) - v * sin(0.29) + 326 * e);
    phase = E - e * sin(E);
    play = false;
    player();
  }
}
let start: PointerEvent | null = null;
$('#grip').addEventListener('touchstart', (ev) => ev.preventDefault(), { passive: false });
sky.onpointerdown = (ev) => {
  start = ev;
  (ev.target as Element).setPointerCapture(ev.pointerId);
  if (ev.pointerType === 'mouse') pointer(ev);
};
sky.onpointermove = (ev) => {
  if (ev.pointerType !== 'mouse' && start && start.target === sky && Math.abs(ev.clientX - start.clientX) < 7) return;
  pointer(ev);
};
sky.onpointerup = (ev) => {
  if (ev.pointerType !== 'mouse' && start && Math.hypot(ev.clientX - start.clientX, ev.clientY - start.clientY) < 7) pointer(start);
  start = null;
};
sky.onpointercancel = () => (start = null);
let drag: { x: number; y: number; dx: number; dy: number; scale: number; resize: boolean; vertical: number; side: number } | null = null,
  dx = 0,
  dy = 0,
  scale = 1;
function move(resize = false) {
  const cx = word.offsetLeft + $('.intro').offsetLeft + word.offsetWidth / 2;
  const cy = word.offsetTop + $('.intro').getBoundingClientRect().top + word.offsetHeight / 2;
  const top = cy - word.offsetHeight / 2;
  const room = $('.actions').getBoundingClientRect().top - top - 10;
  scale = clamp(scale, 0.6, Math.min(1.47, (w - 28) / word.offsetWidth, room / word.offsetHeight));
  if (resize) dy = clamp(dy, ((scale - 1) * word.offsetHeight) / 2, room - ((1 + scale) * word.offsetHeight) / 2);
  const a = (word.offsetWidth * scale) / 2 + 12,
    b = (word.offsetHeight * scale) / 2 + 12;
  dx = clamp(dx, a - cx, w - a - cx);
  dy = clamp(dy, b - cy + h * 0.1, h * 0.87 - b - cy);
  wake(true);
  word.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + scale + ')';
}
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
    dx = drag.dx;
    dy = drag.dy;
  } else {
    dx = drag.dx + mx;
    dy = drag.dy + ev.clientY - drag.y;
  }
  move(drag.resize);
};
word.onlostpointercapture = () => (drag = null);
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
function latexReady() {
  if (!jax)
    jax = script(TEMPLATE + 'tex.js')
      .then(() => script(TEMPLATE + 'theme/mathjax-config.js'))
      .then(() => script(TEMPLATE + 'theme/vendor/mathjax/tex-svg.js'))
      .then(() => window.MathJax.startup.promise)
      .then(() => {
        window.MathJax.startup.output.options.fontCache = 'local';
        render();
      });
}
async function render() {
  const id = ++version;
  try {
    window.MathJax.texReset();
    const node = await window.MathJax.tex2svgPromise(latex.value, { display: true });
    if (id !== version) return;
    node.removeAttribute('tabindex');
    node.inert = true;
    if (
      latex.value.trim() === '\\' ||
      node.querySelector('[data-mjx-error], [data-mml-node="mtext"][fill="red"], [data-mml-node="merror"]') ||
      !latex.value.trim()
    )
      throw Error();
    const svg = node.querySelector('svg')!;
    svg.style.width = svg.getAttribute('width')!;
    svg.style.height = svg.getAttribute('height')!;
    $('#math').replaceChildren(node);
    latex.removeAttribute('aria-invalid');
  } catch {
    latex.setAttribute('aria-invalid', 'true');
  }
}
latex.oninput = () => {
  clearTimeout(timer);
  timer = setTimeout(render, 150);
};
$('#reset').onclick = () => {
  latex.value = latex.defaultValue;
  render();
};
$('#math').onclick = () => {
  if (slide !== 1) go(1);
  else latex.focus({ preventScroll: true });
};
const deckWindow = () => frame.contentWindow as DeckWindow;
function openDeck() {
  frame.src = `${TEMPLATE}index.html?theme=${root.dataset.theme}`;
}
frame.onload = () => {
  const deck = deckWindow().Reveal;
  function boundaries() {
    const fragments = deck.availableFragments();
    back.disabled = deck.isFirstSlide() && !fragments.prev;
    forward.disabled = deck.isLastSlide() && !fragments.next;
  }
  for (const event of ['ready', 'slidechanged', 'fragmentshown', 'fragmenthidden']) deck.on(event, boundaries);
  if (deck.isReady()) boundaries();
};
forward.onclick = () => deckWindow().postMessage(JSON.stringify({ method: 'next' }), '*');
back.onclick = () => deckWindow().postMessage(JSON.stringify({ method: 'prev' }), '*');
function theme() {
  buttons.forEach((b, i) => (b.style.backgroundImage = `var(--${root.dataset.theme}-${i})`));
  if (frame.src)
    try {
      deckWindow().Beeson.theme.set(root.dataset.theme!);
    } catch {
      openDeck();
    }
  paint();
}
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
  const top = $('#scroll i').offsetHeight;
  if (top !== height) scrollTo({ top: slide * top, behavior: 'instant' });
  height = top;
  syncSlide();
  move(true);
  centerLens();
});
const windows = root.dataset.os === 'win';
const download = $<HTMLAnchorElement>('#download');
$('#download span').textContent = windows ? 'Download for Windows' : 'Download for macOS';
download.href = RELEASE + (windows ? 'windows-x64.exe' : 'mac-universal.zip');
if (!windows)
  navigator.userAgentData?.getHighEntropyValues(['architecture']).then(({ architecture }) => {
    if (architecture) download.href = `${RELEASE}mac-${architecture === 'arm' ? 'arm64' : 'x64'}.zip`;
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
let height = $('#scroll i').offsetHeight;
size();
syncSlide();
player();
theme();
document.fonts.ready.then(() => wake(true));
still.onchange = () => {
  play = !still.matches;
  player();
};
