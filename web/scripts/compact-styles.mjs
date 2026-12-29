import { readFileSync } from 'node:fs';

const STYLE_SHEET = /`\n(?::host|\.theme-toggle)[^`]*`/g;
const SPACE = /(\$\{[^}]*\})|\s*([{};])\s*|(:) |\n\s*/g;
const compact = (css) => css.replace(SPACE, (_, expression, mark, colon) => expression ?? mark ?? colon ?? ' ');

export const compactStyles = {
  name: 'compact-styles',
  setup: (esbuild) =>
    esbuild.onLoad({ filter: /[\\/]src[\\/].*\.ts$/ }, ({ path }) => ({ loader: 'ts', contents: readFileSync(path, 'utf8').replace(STYLE_SHEET, compact) })),
};
