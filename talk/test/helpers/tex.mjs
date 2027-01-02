import { cpSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { compileFigure } from '../../scripts/figures.mjs';
import { engineIn } from '../../src/edit/figure-offers.ts';
import { ENGINE_FOLDER } from '../../src/layout.mjs';

const sample = (name) => ({ dir: resolve('test/tex', name), name });
const boxes = readdirSync('test/tex/graphics/tikz').filter((file) => file.endsWith('.tex'));
export const FIGURES = ['plain', 'plot', 'circuit'].map(sample);
export const MORE_FIGURES = [
  { dir: resolve('.'), name: 'cr3bp', box: { width: 604, height: 396 } },
  ...['cancel', 'fontawesome5', 'libertine', 'mathrsfs', 'physics', 'siunitx', 'tcolorbox', 'text-fonts', 'xfrac'].map(sample),
  ...boxes.map((file) => ({ dir: resolve('test/tex/graphics'), name: basename(file, '.tex') })),
];

export const ENGINE = engineIn(resolve('.'));
export const INDEX = `${ENGINE_FOLDER}/${ENGINE}`;
export const withEngine = (talk) => cpSync(resolve(ENGINE_FOLDER), join(talk, ENGINE_FOLDER), { recursive: true });

export const START = `window.__tex ??= (() => {
  const worker = new Worker('theme/tex-worker.mjs', { type: 'module' });
  const waiting = new Map();
  worker.onerror = (e) => waiting.forEach(({ fail }) => fail(new Error(e.message || 'the worker failed')));
  worker.onmessage = ({ data }) => {
    if ('unable' in data) waiting.forEach(({ fail }) => fail(new Error(data.unable)));
    if ('answer' in data) waiting.get(data.id)?.done(data.answer);
  };
  let count = 0;
  return (job) => new Promise((done, fail) => {
    const id = String(++count);
    waiting.set(id, { done, fail });
    worker.postMessage({ id, job, page: location.href });
  });
})()`;

export const engineOf = (page, seen = () => {}, engine = INDEX) => async (job) => {
  const answer = await page.evaluate(`(${START}, window.__tex(${JSON.stringify({ ...job, engine })}))`);
  seen(answer);
  return answer;
};

export const compiledBy = (page, figure, seen, engine) => compileFigure({ ...figure, tools: { latex: null, dvisvgm: null }, engine: engineOf(page, seen, engine) });

export function written(file) {
  const context = { window: {} };
  runInNewContext(readFileSync(file, 'utf8'), context);
  return JSON.parse(JSON.stringify(context.window.beesonFigures[basename(file, '.js')]));
}

export const nativeOf = ({ dir, name }) => written(join(dir, 'tikz', `${name}.js`));

const SHOWN = ['light', 'dark', 'width', 'height', 'scale', 'parts'];
const sorted = (definitions) => definitions.split(/(?=<)/).map((part) => part.trim()).sort().join('\n');
export const shownIn = (figure) => Object.fromEntries(SHOWN.map((key) => [key, typeof figure[key] === 'string' ? figure[key].replace(/<defs>[\s\S]*?<\/defs>/g, sorted) : figure[key]]));
