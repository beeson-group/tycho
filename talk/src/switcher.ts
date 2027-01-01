import { isTheme, storedTheme, ThemeToggle, type ThemeName as Theme } from '../../web/src/runtime/theme-toggle.ts';
import { Orbits } from './orbits.ts';

const KEY = 'beeson-theme';
const root = document.documentElement;

export function get(): Theme {
  return root.dataset.theme === 'light' ? 'light' : 'dark';
}

function ghosts({ x, y }: { x: number; y: number }): { lift: () => void; undo: () => void } | null {
  for (const fade of document.body.getAnimations()) fade.finish();
  const deck = document.querySelector<HTMLElement>('.reveal');
  const live = [...document.querySelectorAll<HTMLElement>('.backdrop')].map((el) => Orbits.of(el)).filter((o) => o?.tracing) as Orbits[];
  if (!deck || !live.length || !CSS.supports('view-transition-class', 'a') || !CSS.supports('selector(:active-view-transition)')) return null;
  const box = deck.getBoundingClientRect();
  const oldBg = getComputedStyle(root).getPropertyValue('--bg').trim();
  deck.style.setProperty('view-transition-name', 'flip-deck');
  const canvases = live.flatMap((o) => o.canvases);
  canvases.forEach((c, k) => {
    c.style.setProperty('view-transition-name', `flip-art-${k}`);
    c.style.setProperty('view-transition-class', 'flip-art');
  });
  const unname = () => {
    for (const c of canvases) { c.style.removeProperty('view-transition-name'); c.style.removeProperty('view-transition-class'); }
  };
  const layer = document.createElement('div');
  layer.className = 'flip-ghost';
  Object.assign(layer.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  let undone = false;
  return {
    lift() {
      if (undone) return;
      root.style.setProperty('--flip-deck-x', `${x - box.left}px`);
      root.style.setProperty('--flip-deck-y', `${y - box.top}px`);
      root.style.setProperty('--flip-old-bg', oldBg);
      deck.style.setProperty('view-transition-name', 'flip-new');
      for (const o of live) o.ghost(layer, box);
      document.body.append(layer);
      unname();
    },
    undo() {
      undone = true;
      unname();
      deck.style.removeProperty('view-transition-name');
      for (const o of live) o.unghost();
      layer.remove();
    },
  };
}

const moving = (tree: Document | ShadowRoot): boolean =>
  tree.getAnimations().some((a) => a.playState === 'running') || [...tree.querySelectorAll('*')].some((el) => el.shadowRoot && moving(el.shadowRoot));

const deck = {
  key: KEY as string | null,
  now: get,
  show(theme: Theme): void {
    root.dataset.theme = theme;
    document.dispatchEvent(new CustomEvent('beeson:theme', { detail: { theme } }));
  },
  still: () => Orbits.reduced() || (window.parent !== window && moving(document)),
  layers: ghosts,
  twin: () => document.querySelector<SVGElement>('.theme-twin'),
};
const part = new ThemeToggle(deck);

export const set = (theme: Theme): void => part.set(theme);
export const toggle = (): void => part.toggle();

export function hold(): () => void {
  const { key } = deck;
  if (!key) return () => {};
  deck.key = null;
  return () => {
    deck.key = key;
    const theme = storedTheme(key);
    if (!theme || theme === get()) return;
    deck.show(theme);
    part.label();
  };
}

export function initTheme(): void {
  const asked = new URLSearchParams(location.search).get('theme');
  const fixed = (window as { beesonMode?: unknown }).beesonMode;
  const pinned = [asked, fixed].find(isTheme);
  if (pinned) deck.key = null;
  root.dataset.theme = pinned ?? storedTheme(KEY) ?? get();
  part.label();
}

export function initSwitcher(): void {
  const { button } = part;
  if (button.isConnected) return;
  button.classList.add('theme-switch');
  button.addEventListener('click', () => button.blur());
  document.querySelector('.reveal')?.append(button);
}

export function forDeck(ev: KeyboardEvent): boolean {
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return false;
  const target = (ev.target instanceof Element ? ev.target : null) ?? document.activeElement;
  return !target?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], tycho-viewer');
}
