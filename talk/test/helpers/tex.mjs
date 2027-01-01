import { cpSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { compileFigure } from '../../scripts/figures.mjs';
import { engineIn } from '../../src/edit/figure-offers.ts';
import { ENGINE_FOLDER } from '../../src/layout.mjs';
import { decodePng } from './png.mjs';

export const PACKAGES = ['cancel', 'fontawesome5', 'libertine', 'physics', 'siunitx', 'tcolorbox', 'xfrac'];
export const FIGURES = [{ dir: resolve('.'), name: 'cr3bp', box: { width: 604, height: 396 } }, ...PACKAGES.map((name) => ({ dir: resolve('test/tex', name), name }))];

export const INDEX = `${ENGINE_FOLDER}/${engineIn(resolve('.'))}`;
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

const shown = (figure, mode) => `(async () => {
  document.body.innerHTML = ${JSON.stringify(figure[mode])};
  Object.assign(document.documentElement.style, { background: '${mode === 'dark' ? '#000' : '#fff'}' });
  Object.assign(document.body.style, { margin: '0', color: '${mode === 'dark' ? '#fff' : '#000'}' });
  const svg = document.body.firstElementChild;
  Object.assign(svg.style, { position: 'absolute', left: '0', top: '0', width: '${figure.width}px', height: '${figure.height}px' });
  for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done));
  return true;
})()`;

export async function pixels(page, figure, mode, grab) {
  await page.evaluate(shown(figure, mode));
  return decodePng(await grab({ x: 0, y: 0, width: Math.ceil(figure.width), height: Math.ceil(figure.height) }));
}

export function difference(a, b, mode) {
  if (a.width !== b.width || a.height !== b.height) return { differ: Infinity, total: a.width * a.height, most: 255 };
  let differ = 0;
  let inked = 0;
  let most = 0;
  const ground = mode === 'dark' ? 0 : 255;
  for (let i = 0; i < a.width * a.height; i++) {
    let by = 0;
    for (let c = 0; c < 3; c++) by = Math.max(by, Math.abs(a.px[i * a.channels + c] - b.px[i * b.channels + c]));
    if (by) differ++;
    if (a.px[i * a.channels] !== ground) inked++;
    most = Math.max(most, by);
  }
  return { differ, inked, total: a.width * a.height, most };
}
