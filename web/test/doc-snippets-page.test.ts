import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Chrome, findChrome } from './chrome-driver';

const root = fileURLToPath(new URL('../..', import.meta.url));
const chromePath = findChrome();
if (chromePath === null && process.env.CI) throw new Error('the test of the doc snippets needs Google Chrome, which CI provides at /usr/bin/google-chrome');

const corpusCase = join(root, 'spec/conformance/rotating-loop');
const guide = readFileSync(join(root, 'docs/api/javascript.md'), 'utf8');
const pageGuide = readFileSync(join(root, 'docs/guide/html.md'), 'utf8');

function fences(markdown: string, lang: string): string[] {
  return [...markdown.matchAll(new RegExp('^```' + lang + '\\n([\\s\\S]*?)^```$', 'gm'))].map((m) => m[1]!);
}

const truncatedBase64 = /\.\.\.<\/script>/;
const jsSnippets = fences(guide, 'js');
const allHtmlSnippets = [...fences(guide, 'html'), ...fences(pageGuide, 'html')];
const htmlSnippets = allHtmlSnippets.filter((s) => !truncatedBase64.test(s));
const truncatedSnippets = allHtmlSnippets.filter((s) => truncatedBase64.test(s));

function asScript(snippet: string): string {
  const imports = [...snippet.matchAll(/^import \{([^}]*)\} from '@beeson-group\/tycho';$/gm)].map((m) => `const {${m[1]}} = tycho;`);
  const body = snippet.replace(/^import .*'@beeson-group\/tycho';$/gm, '');
  return `(async () => { ${imports.join('\n')}\n${body}\n})()`;
}

const FIXTURE = `
const viewer = document.querySelector('tycho-viewer');
const version = tycho.SCENE_MAJOR + '.' + tycho.SCENE_MINOR;
const scene = {
  format: 'tycho-scene', version, title: 'snippets',
  frames: { a: {} },
  trajectory_sets: { orbit: { frame: 'a', trajectories: 1, offsets: 'orbit/offsets', positions: 'orbit/positions', channels: { time: { array: 'orbit/time' } } } },
  inputs: { c: { kind: 'number', min: 3, max: 3.2, default: 3.1 } },
  clock: { mode: 'fraction', channels: ['@index'], frame_count: 4, seconds: 0.5 },
  steps: [{ id: 'start', at: 0 }, { id: 'half', at: 0.25 }],
  panels: { main: { frame: 'a', camera: { kind: '2d' }, reference: { sets: { set: 'orbit' }, member: { index: 0 } }, layers: [{ kind: 'trajectories', sets: { set: 'orbit' }, members: 'all' }] } },
  initial: { clock: { channel: '@index' }, panels: { p1: { panel: 'main' } }, layout: { kind: 'panel', id: 'p1' } },
};
function ellipse(n, a) {
  const positions = new Float64Array(3 * n), time = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    positions[3 * i] = a * Math.cos((2 * Math.PI * i) / (n - 1));
    positions[3 * i + 1] = Math.sin((2 * Math.PI * i) / (n - 1));
    time[i] = i;
  }
  return { 'orbit/offsets': Uint32Array.of(0, n), 'orbit/positions': { data: positions, shape: [n, 3] }, 'orbit/time': time };
}
const integrate = (c) => ellipse(200, c);
const dragged = ellipse(2000, 2)['orbit/positions'].data;
const nearestMarker = (point) => point;
const propagate = () => {};
const corrected = (points) => ({ points });
const departure = null;
const arrival = null;
const nearestOn = (orbit, point) => point;
const xs = [-0.5, 0, 0.5];
const ys = [0, 0.5, 0];
let sceneText, dataBytes;
window.ready = (async () => {
  sceneText = await fetch('scene.tys').then((r) => r.text());
  dataBytes = new Uint8Array(await fetch('data.tyd').then((r) => r.arrayBuffer()));
  await viewer.loadArrays(scene, integrate(3.1));
})();
`;

const JS_PAGE = `<!doctype html><html><head><meta charset="utf-8"><style>
tycho-viewer { display: block; width: 640px; height: 480px; }
</style><script src="tycho.js"></script></head><body>
<tycho-viewer theme="dark"></tycho-viewer><span id="rate"></span><button id="next">Next</button><button id="undo">Undo</button><button id="correct">Correct</button>
<script>${FIXTURE}</script>
</body></html>`;

const htmlPage = (snippet: string) => `<!doctype html><html><head><meta charset="utf-8"><script src="tycho.js"></script></head><body>
${snippet}
</body></html>`;

const LOOP_PAGE = htmlPage('<tycho-viewer scene="scene.tys" data="data.tyd" style="display: block; width: 320px; height: 240px"></tycho-viewer>');

const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.tys': 'application/json', '.tyd': 'application/octet-stream' };

describe('the dist files that the guide loads from a CDN', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'web/package.json'), 'utf8')) as { files: string[] };

  it.each(['dist/tycho.esm.js', 'dist/tycho.js'])('%s is named in the guide and published in the package', (file) => {
    expect(guide).toContain(`/${file}"`);
    expect(manifest.files).toContain(file);
  });
});

describe.skipIf(chromePath === null)('the JavaScript and HTML snippets of the docs', () => {
  let chrome: Chrome;
  let dir: string;
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tycho-snippets-'));
    copyFileSync(inject('tychoBundle'), join(dir, 'tycho.js'));
    writeFileSync(join(dir, 'scene.tys'), readFileSync(join(corpusCase, 'scene.tys')));
    writeFileSync(join(dir, 'data.tyd'), readFileSync(join(corpusCase, 'data.tyd')));
    writeFileSync(join(dir, 'js.html'), JS_PAGE);
    writeFileSync(join(dir, 'loop.html'), LOOP_PAGE);
    htmlSnippets.forEach((snippet, i) => writeFileSync(join(dir, `html-${i}.html`), htmlPage(snippet)));
    server = createServer((req, res) => {
      try {
        const name = new URL(req.url ?? '/', 'http://localhost').pathname.slice(1);
        const body = readFileSync(join(dir, name));
        res.writeHead(200, { 'content-type': types[extname(name)] ?? 'application/octet-stream' }).end(body);
      } catch {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
    chrome = await Chrome.launch(chromePath!);
    await chrome.send('Page.enable');
    await chrome.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.pageErrors = []; addEventListener('error', (e) => pageErrors.push(e.message)); addEventListener('unhandledrejection', (e) => pageErrors.push(String(e.reason)));`,
    });
  }, 90000);

  afterAll(async () => {
    await chrome?.close();
    await new Promise((resolve) => server?.close(resolve));
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  async function open(page: string): Promise<void> {
    await chrome.send('Page.navigate', { url: `${origin}/${page}` });
    await chrome.evaluate(`new Promise((r) => { const t = () => (document.readyState === 'complete' ? r(1) : setTimeout(t, 30)); t(); })`);
  }

  const viewersReady = `new Promise((resolve, reject) => {
    const deadline = performance.now() + 20000;
    const frames = [...document.querySelectorAll('iframe')].map((f) => f.contentDocument);
    const viewers = () => [document, ...frames].flatMap((d) => (d === null ? [] : [...d.querySelectorAll('tycho-viewer')]));
    const t = () => {
      const all = viewers();
      if (all.length > 0 && all.every((v) => v.state !== null)) resolve(all.length);
      else if (performance.now() > deadline) reject(new Error('a viewer of the snippet did not show its scene'));
      else setTimeout(t, 50);
    };
    t();
  })`;

  it('found the snippets', () => {
    expect(jsSnippets.length).toBeGreaterThan(5);
    expect(htmlSnippets.length).toBeGreaterThan(2);
  });

  it('skips only the snippet of embedded blocks, whose base64 is cut short', () => {
    expect(truncatedSnippets.map((s) => s.split('\n').slice(0, 2).join('\n'))).toEqual([
      '<tycho-viewer>\n<script type="application/octet-stream" data-tycho="scene" data-encoding="base64">eyJmb3JtYXQiOi...</script>',
    ]);
  });

  it.each(jsSnippets.map((s, i) => [i, s.split('\n').find((l) => l.trim() !== '' && !l.startsWith('import')) ?? s] as const))(
    'js snippet %i runs, and the buttons of the page are then clicked on a board with a sketch, without an error: %s',
    async (i) => {
      await open('js.html');
      await chrome.evaluate('window.ready');
      await chrome.evaluate(asScript(jsSnippets[i]!));
      await chrome.evaluate(`(async () => {
        while (viewer.panelView('p1') === null) await new Promise((r) => requestAnimationFrame(r));
        viewer.addSketch('p1', [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0.5, 0.5, 0], { controlPoints: true });
        for (const button of document.querySelectorAll('button')) button.click();
        for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
      })()`);
      expect(await chrome.evaluate<boolean>(`document.querySelector('tycho-viewer').state !== null`)).toBe(true);
      expect(await chrome.evaluate<string[]>('pageErrors')).toEqual([]);
    },
    60000,
  );

  it.each(htmlSnippets.map((s, i) => [i, s.split('\n').find((l) => l.includes('<') && !l.includes('style')) ?? s] as const))(
    'html snippet %i shows its viewers: %s',
    async (i) => {
      await open(`html-${i}.html`);
      const hasViewer = htmlSnippets[i]!.includes('tycho-viewer') || htmlSnippets[i]!.includes('<iframe');
      const drawnSliders = `[...document.querySelectorAll('tycho-slider')].filter((s) => s.shadowRoot.querySelector('.rail').clientWidth > 0).length`;
      if (hasViewer) expect(await chrome.evaluate<number>(viewersReady)).toBeGreaterThan(0);
      else if (htmlSnippets[i]!.includes('<tycho-slider')) expect(await chrome.evaluate<number>(drawnSliders)).toBeGreaterThan(0);
      else if (htmlSnippets[i]!.includes('<tycho-member-count'))
        expect(
          await chrome.evaluate(`(() => { const s = document.querySelector('tycho-member-strip'); const c = document.querySelector('tycho-member-count');
            return { strip: s.shadowRoot.querySelector('tycho-slider').clientWidth > 0, own: getComputedStyle(s.shadowRoot.querySelector('.count')).display,
              count: c.getBoundingClientRect().width > 0 }; })()`),
        ).toEqual({ strip: true, own: 'none', count: true });
      else expect(await chrome.evaluate<number>(`document.querySelectorAll('svg').length`)).toBeGreaterThan(0);
      expect(await chrome.evaluate<string[]>('pageErrors')).toEqual([]);
    },
    60000,
  );
});
