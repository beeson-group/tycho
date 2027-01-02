import { CONTRAST, glyphSvg } from './icons';

export type ThemeName = 'dark' | 'light';

interface Point {
  x: number;
  y: number;
}

export interface Themed {
  key: string | null;
  now(): ThemeName;
  show(theme: ThemeName): void;
  still(): boolean;
  layers?(at: Point): { lift(): void; undo(): void } | null;
  twin?(): SVGElement | null;
}

const SWEEP_MS = 900;
export const FLIP = '400ms ease-out 50ms both';
const [MOON] = CONTRAST.filled;
const MOON_ANGLE = 2 * Math.PI - Math.acos(5.5 / 9);

function moonPath(angle: number): string {
  const width = 9 * Math.cos(angle);
  const right = Math.sin(angle) > 0;
  return `M12 3a9 9 0 0 ${right ? 1 : 0} 0 18 ${Math.abs(width).toFixed(3)} 9 0 0 ${right === width > 0 ? 0 : 1} 0-18z`;
}

const CSS = `
.theme-toggle { padding: 0; border: 0; border-radius: 50%; background: none; color: var(--muted, var(--dim)); cursor: pointer; opacity: 0.45;
  transition: opacity 200ms ease-out; }
.theme-toggle svg { display: block; width: 120%; height: 120%; margin: -10%; pointer-events: none; }
.theme-toggle:hover, .theme-toggle:focus-visible { opacity: 1; }
@media (pointer: coarse), (hover: none) { .theme-toggle::after { content: ''; position: absolute; inset: calc(50% - 22px); } }
@media (prefers-reduced-motion: reduce) { .theme-toggle { transition: none; } }
::view-transition-old(root), ::view-transition-new(root) { animation: none; mix-blend-mode: normal; }
::view-transition-old(root), html.to-dark::view-transition-new(root) { z-index: 1; }
::view-transition-new(root), html.to-dark::view-transition-old(root) { z-index: 9999; }
html.to-light::view-transition-new(root) { animation: flip-open ${FLIP}; }
html.to-dark::view-transition-old(root) { animation: flip-close ${FLIP}; }
.theme-moon { position: fixed; pointer-events: none; view-transition-name: theme-moon; }
::view-transition-group(theme-moon) { --flip-x: var(--moon-x); --flip-y: var(--moon-y); z-index: 10000; animation: flip-close ${FLIP}; }
::view-transition-old(theme-moon) { display: none; }
::view-transition-new(theme-moon) { animation: none; }
::view-transition-group(theme-twin) { z-index: 10000; animation: none; }
::view-transition-old(theme-twin) { display: none; }
::view-transition-new(theme-twin) { animation: none; }
@keyframes flip-open {
  from { clip-path: circle(0px at var(--flip-x) var(--flip-y)); }
  to { clip-path: circle(var(--flip-r) at var(--flip-x) var(--flip-y)); }
}
@keyframes flip-close {
  from { clip-path: circle(var(--flip-r) at var(--flip-x) var(--flip-y)); }
  to { clip-path: circle(0px at var(--flip-x) var(--flip-y)); }
}`;

export const isTheme = (v: unknown): v is ThemeName => v === 'dark' || v === 'light';

export function storedTheme(key: string): ThemeName | null {
  try {
    const theme = localStorage.getItem(key);
    return isTheme(theme) ? theme : null;
  } catch {
    return null;
  }
}

export class Moon {
  private left = 0;
  private sweep = 0;
  private readonly paint: (now: string, old: string) => void;

  constructor(paint: (now: string, old: string) => void) {
    this.paint = paint;
  }

  turn(): void {
    const sweep = ++this.sweep;
    const from = (this.left += Math.PI);
    let start: number | undefined;
    const step = (time: number) => {
      if (sweep !== this.sweep) return;
      start ??= time;
      const t = Math.min((time - start) / SWEEP_MS, 1);
      this.show(from * (1 - t * t * (3 - 2 * t)));
      if (t < 1) requestAnimationFrame(step);
    };
    this.show(from);
    requestAnimationFrame(step);
  }

  rest(): void {
    this.sweep++;
    this.show(0);
  }

  private show(left: number): void {
    this.left = left;
    const angle = MOON_ANGLE - left;
    this.paint(left === 0 ? MOON : moonPath(angle), moonPath(angle + Math.PI));
  }
}

export class ThemeToggle {
  readonly button = document.createElement('button');
  private wanted: ThemeName | null = null;
  private flip: unknown = null;
  private undo: (() => void) | undefined;
  private oldMoon: SVGSVGElement | null = null;
  private readonly moon = new Moon((now, old) => {
    for (const moon of [this.button.firstElementChild!, this.page.twin?.()]) moon?.lastElementChild!.setAttribute('d', now);
    this.oldMoon?.lastElementChild!.setAttribute('d', old);
  });
  private readonly page: Themed;

  constructor(page: Themed) {
    this.page = page;
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.append(style);
    this.button.type = 'button';
    this.button.className = 'theme-toggle';
    this.button.append(glyphSvg(CONTRAST));
    this.button.addEventListener('click', (ev) => this.toggle(ev.detail > 0 ? { x: ev.clientX, y: ev.clientY } : undefined));
    this.label();
    addEventListener('storage', (ev) => {
      if (ev.key !== null && ev.key === page.key && isTheme(ev.newValue) && ev.newValue !== this.latest()) this.cut(ev.newValue);
    });
  }

  label(): void {
    this.button.setAttribute('aria-label', this.page.now() === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
  }

  toggle(at?: Point): void {
    this.set(this.latest() === 'dark' ? 'light' : 'dark', at);
  }

  set(theme: ThemeName, at?: Point): void {
    if (!isTheme(theme) || theme === this.latest()) return;
    try {
      if (this.page.key !== null) localStorage.setItem(this.page.key, theme);
    } catch {}
    if (!document.startViewTransition || this.page.still()) return this.cut(theme);
    this.wanted = theme;
    this.undo?.();
    const b = this.button.getBoundingClientRect();
    const x = at?.x ?? (b.width > 0 ? b.left + b.width / 2 : innerWidth);
    const y = at?.y ?? b.top + b.height / 2;
    const { style, classList } = document.documentElement;
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    classList.toggle('to-dark', theme === 'dark');
    classList.toggle('to-light', theme === 'light');
    const layers = this.page.layers?.({ x, y });
    const moon = theme === 'dark' ? this.liftMoon({ x, y }) : null;
    const undoTwin = this.nameTwin();
    this.undo = () => {
      layers?.undo();
      moon?.undo();
      undoTwin?.();
    };
    const flip = document.startViewTransition(() => {
      for (const [name, value] of Object.entries({ x, y, r })) style.setProperty(`--flip-${name}`, `${value}px`);
      layers?.lift();
      moon?.lift();
      this.show(this.wanted ?? theme);
      this.moon.turn();
    });
    this.flip = flip;
    flip.ready.catch(() => {});
    flip.finished
      .finally(() => {
        if (this.flip !== flip) return;
        this.wanted = null;
        classList.remove('to-dark', 'to-light');
        this.undo?.();
        this.undo = undefined;
      })
      .catch(() => {});
  }

  private liftMoon({ x, y }: Point): { lift(): void; undo(): void } | null {
    const { left, top, width, height } = this.button.firstElementChild!.getBoundingClientRect();
    if (width === 0) return null;
    const { color, opacity } = getComputedStyle(this.button);
    const moon = glyphSvg(CONTRAST);
    moon.classList.add('theme-moon');
    Object.assign(moon.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, color, opacity });
    const unname = () => this.button.style.removeProperty('view-transition-name');
    this.button.style.setProperty('view-transition-name', 'theme-moon');
    let undone = false;
    return {
      lift: () => {
        if (undone) return;
        unname();
        const { style } = document.documentElement;
        style.setProperty('--moon-x', `${x - left}px`);
        style.setProperty('--moon-y', `${y - top}px`);
        this.oldMoon = moon;
        document.body.append(moon);
      },
      undo: () => {
        undone = true;
        unname();
        moon.remove();
        if (this.oldMoon === moon) this.oldMoon = null;
      },
    };
  }

  private nameTwin(): (() => void) | null {
    const twin = this.page.twin?.();
    if (!twin) return null;
    const { left, top, width, height } = twin.getBoundingClientRect();
    if (width === 0 || !twin.parentElement!.contains(document.elementFromPoint(left + width / 2, top + height / 2))) return null;
    twin.style.setProperty('view-transition-name', 'theme-twin');
    return () => twin.style.removeProperty('view-transition-name');
  }

  private latest(): ThemeName {
    return this.wanted ?? this.page.now();
  }

  private cut(theme: ThemeName): void {
    if (this.wanted !== null) this.wanted = theme;
    this.show(theme);
  }

  private show(theme: ThemeName): void {
    this.page.show(theme);
    this.label();
  }
}
