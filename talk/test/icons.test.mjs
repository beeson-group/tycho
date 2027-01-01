import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { BAN, CIRCLE_ARROW_UP, CLOUD_ALERT, DATABASE, EDITOR_GLYPHS, GLOBE, GLYPHS, ICON_GRID, OCTICONS, PEOPLE } from '../../web/src/runtime/icons.ts';
import { hasIcon } from '../src/editor/ui/icons.ts';

const SHARED = resolve('../web/src/runtime/icons.ts');
const filesOf = (folder, kinds = /\.(ts|tsx|js|mjs|py|html)$/) =>
  readdirSync(folder, { recursive: true })
    .filter((path) => kinds.test(path) && !/node_modules|vendor|dist/.test(path))
    .map((path) => join(folder, path))
    .filter((path) => path !== SHARED);

test('there is one copy of each icon of the editor and of the runtime', () => {
  const sets = [GLYPHS, EDITOR_GLYPHS, OCTICONS, { people: PEOPLE, circleArrowUp: CIRCLE_ARROW_UP, globe: GLOBE, ban: BAN, cloudAlert: CLOUD_ALERT, database: DATABASE }];
  const paths = sets.flatMap((set) => Object.entries(set).flatMap(([name, { d, filled = [] }]) => [...d, ...filled].map((path) => [name, path])));
  const own = Object.entries(EDITOR_GLYPHS).map(([name, glyph]) => [JSON.stringify(glyph), name]);
  assert.equal(new Set([...own, ...Object.entries(GLYPHS).map(([name, glyph]) => [JSON.stringify(glyph), name])].map(([glyph]) => glyph)).size, own.length + Object.keys(GLYPHS).length);
  const files = ['src', 'app/web/src', '../web/src', '../observer'].flatMap((folder) => filesOf(resolve(folder)));
  assert.ok(files.length > 100);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const [name, path] of paths) if (path.length > 12) assert.ok(!text.includes(path), `${file} has a copy of the icon ${name}`);
  }
});

test('the Octicons are the icons of primer/octicons 19.44.0, filled on their own grid', () => {
  const digest = (path) => createHash('sha256').update(path).digest('hex').slice(0, 16);
  assert.deepEqual(Object.entries(OCTICONS).map(([name, { d, filled, grid = ICON_GRID }]) => [name, grid, d.length, filled.map(digest).join()]), [
    ['octicon-mark-github', 24, 0, 'fd34a5c2908d8dfb'],
    ['octicon-search', 16, 0, '55e0f899c6e2ea02'],
    ['octicon-lock', 16, 0, '24a5c7b21684b0dc'],
    ['octicon-repo', 16, 0, '8dfe109964ae0b7b'],
  ]);
});

test('the line width of the icons is written once', () => {
  const drawsGlyph = /import \{[^}]*\b(?!SVG\b)[A-Z]{3,}\b[^}]*\} from '[^']*\/icons(\.\w+)?'/;
  const files = ['src', 'app/web/src', '../web/src', '../observer'].flatMap((folder) => filesOf(resolve(folder), /\.(ts|tsx|js|css|html|py)$/));
  const drawing = files.filter((file) => file.startsWith(resolve('app/web/src')) || drawsGlyph.test(readFileSync(file, 'utf8')));
  assert.ok(drawing.length > 4);
  for (const file of [SHARED, ...drawing]) assert.doesNotMatch(readFileSync(file, 'utf8'), /(stroke-?width|lineWidth)\W{0,8}\d/i, `${file} writes a line width`);
  for (const file of files) assert.doesNotMatch(readFileSync(file, 'utf8'), /(svg\.i|icon)( svg)?\s*\{[^}]*stroke-width/, `${file} sets the line width of an icon in a style`);
});

test('the editor has no icon on a grid of its own', () => {
  for (const file of ['ui/icons.ts', 'shell/toolbar.ts', 'find.ts', 'inspector/controls.ts', 'inspector/arrange.ts', 'inspector/text.ts', 'ui/dialog.ts'])
    assert.doesNotMatch(readFileSync(resolve('src/editor', file), 'utf8'), /0 0 (16 16|20 20)/, file);
});

test('each icon that the editor asks for by name is in the set', () => {
  const named = /\bicon\('([^'$]+)'|\bicon: '([^'$]+)'|\btool\([\d.]+, '([^'$]+)'/g;
  const asked = filesOf(resolve('src')).flatMap((file) => [...readFileSync(file, 'utf8').matchAll(named)].map((found) => [found[1] ?? found[2] ?? found[3], file]));
  const arrange = resolve('src/editor/inspector/arrange.ts');
  const sets = [...readFileSync(arrange, 'utf8').matchAll(/\bset\('[^']+', '(\w+)', \[([^\]]+)\]/g)].flatMap(([, of, names]) => names.match(/\w+/g).map((name) => [`${of}-${name}`, arrange]));
  assert.ok(asked.length > 30 && sets.length > 5);
  for (const [name, file] of [...asked, ...sets]) assert.ok(hasIcon(name), `${file} asks for the icon ${name}, which is not in the set`);
  assert.equal(hasIcon('shape:rectangle') && !hasIcon('shape:none') && !hasIcon('none'), true);
});
