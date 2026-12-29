import type { Scene } from '../scene.js';
import { isDark, PALETTES, sceneTheme } from './colors.js';
import { storedTheme, ThemeToggle, type ThemeName } from './theme-toggle.js';

const KEY = 'tycho-theme';

export class PageTheme {
  private readonly light = matchMedia('(prefers-color-scheme: light)');
  private readonly toggle: ThemeToggle | null = null;
  private chosen: ThemeName | null = null;
  private own: ThemeName | null = null;

  constructor(
    private readonly viewer: HTMLElement,
    withToggle: boolean,
    private readonly changed: () => void,
  ) {
    if (withToggle) {
      this.chosen = storedTheme(KEY);
      this.toggle = new ThemeToggle({
        key: KEY,
        now: () => this.now(),
        show: (theme) => {
          this.chosen = theme;
          this.show();
        },
        still: () => matchMedia('(prefers-reduced-motion: reduce)').matches,
      });
      this.toggle.button.slot = 'title';
      viewer.append(this.toggle.button);
    }
    this.light.addEventListener('change', () => this.show());
    this.show();
  }

  name(scene: Scene): ThemeName | null {
    const hasColors = Object.keys(scene.theme ?? {}).some((key) => key !== 'font');
    this.own = !hasColors ? null : isDark(sceneTheme(scene).background) ? 'dark' : 'light';
    return this.now() === this.own ? null : this.now();
  }

  paint(background: string): void {
    const { style } = document.documentElement;
    style.background = background;
    style.colorScheme = `only ${this.now()}`;
    this.toggle?.label();
  }

  private show(): void {
    this.paint(PALETTES[this.now()].background);
    this.changed();
  }

  private now(): ThemeName {
    const built = this.viewer.getAttribute('theme') as ThemeName | null;
    return this.chosen ?? built ?? this.own ?? (this.light.matches ? 'light' : 'dark');
  }
}
