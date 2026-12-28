import { COLORS, PALETTES, TOWARD_BACKGROUND } from './colors.js';

const towardBackground = (t: number) => `color-mix(in srgb, var(--fg) ${Number((100 * (1 - t)).toFixed(1))}%, var(--bg))`;

const bySchemeOfPage = (light: string, dark: string) => `light-dark(${light}, ${dark})`;

export const PART_CSS = [
  ':host {',
  `--bg: var(--tycho-ui-background, var(--tycho-background, ${bySchemeOfPage(PALETTES.light.background, PALETTES.dark.background)}));`,
  `--fg: var(--tycho-ui-foreground, var(--tycho-foreground, ${bySchemeOfPage(PALETTES.light.foreground, PALETTES.dark.foreground)}));`,
  '--highlight: var(--tycho-ui-highlight, var(--fg));',
  ...Object.entries(TOWARD_BACKGROUND).map(([k, t]) => `--${k}: ${towardBackground(t)};`),
  '--accent: var(--tycho-ui-accent, var(--tycho-accent, var(--fg)));',
  '--accent-text: var(--tycho-ui-accent-text, var(--tycho-accent-text, var(--bg)));',
  `--error: ${COLORS.error};`,
  'color: var(--fg);',
  '--font: var(--tycho-font, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif);',
  'font-family: var(--font);',
  'font-variant-numeric: tabular-nums;',
  '}',
  ':focus-visible { outline: 2px solid var(--highlight); outline-offset: 2px; }',
].join('\n');

export function partStyle(css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = `${PART_CSS}\n${css}`;
  return style;
}
