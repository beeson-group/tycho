import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ENGINE_WORKER } from '../../src/layout.mjs';
import { C } from './client.mjs';
import { startEdit, stopEdit, talkFolder } from './session.mjs';

export const BOX = { width: 604, height: 396 };
export const DECK = `<!doctype html>
<html>
<head>
<link rel="icon" href="brand/favicon-32x32.png" sizes="32x32" type="image/png">
<link rel="stylesheet" href="theme/vendor/reveal/reset.css">
<link rel="stylesheet" href="theme/vendor/reveal/reveal.css">
<link rel="stylesheet" href="theme/beeson.css">
</head>
<body>
<div class="reveal"><div class="slides">
<section>
  <h2>One</h2>
  <p>First slide</p>
  <div class="figure-box tikz" data-figure="cr3bp" style="width: ${BOX.width}px; height: ${BOX.height}px"></div>
</section>
<section>
  <h2>Two</h2>
</section>
</div></div>
<script src="theme/vendor/reveal/reveal.js"></script>
<script src="theme/beeson.js"></script>
<script>Beeson.start();</script>
</body>
</html>
`;
export const SOURCE = readFileSync('tikz/cr3bp.tex', 'utf8');
export const SMALL = '\\begin{tikzpicture}\\draw (0,0) -- (1,1);\\end{tikzpicture}\n';
export const ofEngine = (path) => path.endsWith(ENGINE_WORKER) || path.startsWith('/engine/');
export async function local(t, { bin = {}, install, compiled = false } = {}) {
  const { root, talk, config } = talkFolder(t, DECK);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['theme', 'brand']) cpSync(resolve(dir), join(talk, dir), { recursive: true });
  install(talk);
  for (const dir of [join(talk, 'tikz'), join(root, 'bin')]) mkdirSync(dir);
  for (const [name, text] of Object.entries(bin)) {
    writeFileSync(join(root, 'bin', name), text);
    chmodSync(join(root, 'bin', name), 0o755);
  }
  cpSync(resolve('preamble.tex'), join(talk, 'preamble.tex'));
  writeFileSync(join(talk, 'tikz', 'cr3bp.tex'), SOURCE);
  if (compiled) cpSync(resolve('tikz/cr3bp.js'), join(talk, 'tikz', 'cr3bp.js'));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, TYCHO_TALK_TEXBIN: join(root, 'bin') } });
  t.after(() => stopEdit(edit));
  return { talk, edit, output: join(talk, 'tikz', 'cr3bp.js') };
}

export const PREVIEWS = `window.__told = [];
window.__answers = [];
window.__workers = 0;
{
  const Own = window.Worker;
  window.Worker = class extends Own {
    constructor(...of) {
      super(...of);
      window.__workers++;
      this.addEventListener('message', ({ data }) => {
        window.__told.push(data.wait ?? 'answer');
        window.__heard = performance.now();
      });
    }
  };
}`;
export const ask = (source, at) => `(${C}.transport.post('figures/preview', { token: ${C}.token, name: 'cr3bp', source: ${JSON.stringify(source)}, box: ${JSON.stringify(BOX)} }).then((answer) => (window.__answers[${at}] = answer), (e) => (window.__answers[${at}] = e.message)), true)`;
