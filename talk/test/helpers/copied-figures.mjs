import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { figureHash, figureScript } from '../../scripts/figures.mjs';
import { talk, TALK } from './client.mjs';
import { click } from './editor.mjs';

export const DIALOG = 'dialog.beeson-edit-dialog.deck-folder';
export const BOX = { width: 300, height: 200 };
export const figureTag = (name) => `<div class="tikz" data-figure="${name}" style="width: ${BOX.width}px; height: ${BOX.height}px"></div>`;
export const slideWith = (title, ...inside) => `<section>\n  <h2>${title}</h2>\n  ${inside.join('\n  ')}\n</section>`;
export const deckWith = (...slides) => TALK.replace('<section>\n  <h2>One</h2>', `${slides.join('\n\n')}\n\n<section>\n  <h2>One</h2>`);
export const plotOf = (csv) => `\\begin{tikzpicture}\n\\begin{axis}\n\\addplot table[x=x, y=y] {${csv}};\n\\end{axis}\n\\end{tikzpicture}\n`;
export const DRAWING = '\\begin{tikzpicture}\n\\draw (0,0) -- (2,1);\n\\end{tikzpicture}\n';

export function put(root, files) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
}

export function compiled(root, name, mark, inputs = []) {
  const source = readFileSync(join(root, 'tikz', `${name}.tex`), 'utf8');
  const svg = (mode) => `<svg xmlns='http://www.w3.org/2000/svg' xmlns:xlink='http://www.w3.org/1999/xlink' width='40' height='20' data-mark='${mark}-${mode}'><defs><path id='tikz-${name}-${mode}-g0' d='M0 0h1'/></defs><use xlink:href='#tikz-${name}-${mode}-g0'/></svg>`;
  const figure = { hash: figureHash({ dir: root, source, box: BOX, inputs }), width: 40, height: 20, scale: 1, parts: [], inputs, dark: svg('dark'), light: svg('light') };
  put(root, { [`tikz/${name}.js`]: figureScript(name, figure) });
}

export async function talkWith(t, deck, files = {}, figures = []) {
  const server = await talk(t, { deck, env: { TYCHO_TALK_TEXBIN: '/no-tex-of-the-tests' } });
  put(server.talk, files);
  for (const [name, mark, inputs] of figures) compiled(server.talk, name, mark, inputs);
  return server;
}

export const fileOf = (server, rel) => (existsSync(join(server.talk, rel)) ? readFileSync(join(server.talk, rel), 'utf8') : null);
export const filesIn = (root, ...folders) => folders.flatMap((d) => (existsSync(join(root, d)) ? readdirSync(join(root, d)).map((n) => `${d}/${n}`) : [])).sort();
export const figureFiles = (server) => filesIn(server.talk, 'tikz', 'data');

export const giveFolder = (page, server) => {
  const files = Object.fromEntries([...figureFiles(server), 'preamble.tex'].map((rel) => [rel, fileOf(server, rel)]).filter(([, text]) => text !== null));
  return page.evaluate(`(() => {
    const files = ${JSON.stringify(files)};
    const dir = (at) => ({
      getDirectoryHandle: async (name) => dir(at + name + '/'),
      getFileHandle: async (name) => {
        window.__read.push(at + name);
        if (!Object.hasOwn(files, at + name)) throw new DOMException(at + name, 'NotFoundError');
        return { getFile: async () => new File([files[at + name]], name) };
      },
    });
    window.__read = [];
    window.__picks = (window.__picks ?? 0);
    window.showDirectoryPicker = async () => (window.__picks++, dir(''));
    return true;
  })()`);
};

export async function answer(page, label) {
  await page.waitFor(`!!document.querySelector('${DIALOG}[open]')`, 20_000);
  const at = await page.evaluate(`(() => { const r = [...document.querySelectorAll('${DIALOG} button')].find((b) => b.textContent === ${JSON.stringify(label)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await click(page, at);
}

export const shown = (title) => `(() => {
  const slide = [...document.querySelectorAll('.reveal .slides > section')].filter((s) => s.querySelector('h2')?.textContent.trim() === ${JSON.stringify(title)});
  return slide.map((s) => [...s.querySelectorAll('.tikz')].map((el) => el.dataset.figure + ' ' + (el.querySelector(':scope > svg')?.dataset.mark ?? el.querySelector(':scope > .tikz-error')?.textContent ?? '')).join(', '));
})()`;
