import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch } from '../../talk/scripts/webdriver.mjs';
import { AUDIT } from '../test/audit.ts';
import { serve } from './headless.mjs';

const browser = process.argv[2];
if (!['firefox', 'safari'].includes(browser)) {
  console.error('usage: node web/scripts/check-page.mjs firefox|safari\n\n  Checks one offline page written by pytycho in the browser, over WebDriver.');
  process.exit(2);
}

const SCENE = `
import sys

import numpy as np
import pytycho as ty

scene = ty.Scene(title="three circles")
frame = scene.frame("frame", axes=("x", "y", "z"))
circles = scene.trajectory_set("circles", frame=frame, periodic=True)
angle = np.linspace(0.0, 2.0 * np.pi, 200)
for radius in (0.5, 1.0, 1.5):
    circles.add(radius * np.column_stack([np.cos(angle), np.sin(angle)]), parameters={"radius": radius})
member = scene.parameter("member", parameter="radius", default=0.5)
scene.clock(channels=["@index"], frame_count=240, seconds=4)
layers = [ty.trajectories(circles), ty.trajectories(circles, member, color="#ff2020", width=4.0), ty.axes()]
scene.panel("main", frame=frame, reference=ty.reference(circles, member), layers=layers)
scene.slider(member, label="radius, $r$", domain=circles)
scene.playback()
scene.readout("caption", "radius ", {"parameter": "radius", "digits": 4}, ", frame ", {"clock": "frame_index"})
scene.write_html(sys.argv[1])
`;

const HEAD = `<script>
window.find = (selector, root = document) => {
  const found = root.querySelector(selector);
  if (found !== null) return found;
  for (const { shadowRoot } of root.querySelectorAll('*')) {
    const inside = shadowRoot && find(selector, shadowRoot);
    if (inside) return inside;
  }
  return null;
};
window.pageErrors = [];
addEventListener('error', (event) => pageErrors.push(event.message));
addEventListener('unhandledrejection', (event) => pageErrors.push(String(event.reason)));
const { error } = console;
console.error = (...args) => (pageErrors.push(args.join(' ')), error(...args));
if (location.search === '?alone') window.parent = window;
if (parent !== window) delete window.VideoEncoder;
const { getContext } = HTMLCanvasElement.prototype;
HTMLCanvasElement.prototype.getContext = function (kind, options) {
  return getContext.call(this, kind, kind === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options);
};
</script>`;

const LINKS = `<!doctype html><head>${HEAD}</head><body><a href="#tyo=one">one</a><script src="tycho.js"></script><script>
const opens = location.search === '?opens';
window.events = [];
window.shown = 'start';
addEventListener('popstate', () => events.push('popstate'));
const { replaceState } = history;
history.replaceState = (...args) => (events.push('numbered'), replaceState.apply(history, args));
const actions = tycho.history.create();
const show = (to) => {
  const from = shown;
  shown = to;
  actions.record({ label: 'show', opens, undo: () => (shown = from), redo: () => (shown = to) });
};
if (opens) actions.openLinks(show);
events.length = 0;
addEventListener('hashchange', () => {
  events.push('hashchange with ' + typeof history.state?.tychoUndo);
  if (!opens) show(location.hash);
});
</script>`;

const SHOWN = `find('tycho-viewer')?.renderer?.panels.size > 0`;
const READOUTS = `[...find('.rgrid').querySelectorAll('b')].map((value) => value.textContent.trim())`;
const DARK = `getComputedStyle(document.documentElement).colorScheme.includes('dark')`;
const MOON = `find('.theme-toggle path:last-child').getAttribute('d')`;
const PLACES = `(function places(root) {
  return [...root.querySelectorAll('*')].flatMap((part) => {
    const { x, y, width, height } = part.getBoundingClientRect();
    return [[part.localName, x, y, width, height].join(' '), ...(part.shadowRoot ? places(part.shadowRoot) : [])];
  });
})(document.body)`;
const PLAY = 'tycho-clock button, button[aria-label^="Play ("], button[aria-label^="Pause ("]';

const folder = mkdtempSync(join(tmpdir(), 'tycho-page-'));
const file = join(folder, 'page.html');
const root = fileURLToPath(new URL('../..', import.meta.url));
const written = spawnSync('uv', ['run', 'python', '-', file], { cwd: root, input: SCENE, stdio: ['pipe', 'inherit', 'inherit'] });
if (written.status !== 0) throw new Error('pytycho did not write the page');
writeFileSync(file, readFileSync(file, 'utf8').replace('<head>', `<head>${HEAD}`));
for (const [name, address] of Object.entries({ phone: 'page.html', alone: 'page.html?alone' }))
  writeFileSync(
    join(folder, `${name}.html`),
    `<!doctype html><body style="margin:0"><iframe src="${address}" style="width:390px;height:844px;border:0"></iframe>`,
  );
writeFileSync(join(folder, 'links.html'), LINKS);
copyFileSync(join(root, 'web/dist/tycho.js'), join(folder, 'tycho.js'));

const server = browser === 'safari' ? await serve(folder) : null;
const address = (name) => (server === null ? pathToFileURL(join(folder, name)).href : server.url(name));
const driver = await launch(browser, { timeout: 60000 });
const page = await driver.newPage();
const evaluate = (code) => page.evaluate(`Promise.resolve().then(() => (${code})).catch((error) => Promise.reject(error.name + ': ' + error.message))`);
const failures = [];

async function check(name, run) {
  const start = Date.now();
  const found = await run().then(
    (value) => (value === true ? null : JSON.stringify(value)),
    (error) => error.message,
  );
  if (found !== null) failures.push(name);
  console.log(`${found === null ? 'ok    ' : 'FAILED'} ${name}, ${((Date.now() - start) / 1000).toFixed(1)} s${found === null ? '' : `\n       ${found}`}`);
}

const reaches = async (condition) => (await page.waitFor(condition), true);

async function press(selector, to) {
  const { x, y, width, height } = await evaluate(
    `(() => { const { x, y, width, height } = find(${JSON.stringify(selector)}).getBoundingClientRect(); return { x, y, width, height }; })()`,
  );
  const start = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
  const move = (point) => ({ type: 'pointerMove', duration: 0, origin: 'viewport', ...point });
  const end = to === undefined ? [] : [move({ x: Math.round(await evaluate(to)), y: start.y })];
  const actions = [move(start), { type: 'pointerDown', button: 0 }, ...end, { type: 'pointerUp', button: 0 }];
  await driver.session('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
}

const redWidth = () =>
  evaluate(`(() => {
    const { canvas } = find('tycho-viewer').renderer;
    const { width, height, clientWidth } = canvas;
    const gl = canvas.getContext('webgl2');
    const data = new Uint8Array(4 * width * height);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    let [least, greatest] = [Infinity, -Infinity];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 200 || data[i + 1] > 90 || data[i + 2] > 90) continue;
      const x = (i / 4) % width;
      least = Math.min(least, x);
      greatest = Math.max(greatest, x);
    }
    return Math.max(0, ((greatest - least) * clientWidth) / width);
  })()`);

async function displays(test) {
  const start = Date.now();
  for (;;) {
    const width = await redWidth();
    if (test(width)) return width;
    if (Date.now() - start > 15000) throw new Error(`the red circle is ${width} px wide`);
  }
}

try {
  let small = 0;
  await check('opens from one file', async () => {
    await page.goto(address('page.html'));
    return reaches(SHOWN);
  });
  await check('draws the circle of the first member with WebGL', async () => {
    small = await displays((width) => width > 50);
    return true;
  });
  await evaluate(`document.fonts.ready.then(() => { window.audit = ${AUDIT}; audit.snap(); })`);
  await check('sets a symbol in the embedded font, in a label and on a canvas', async () => {
    const symbol = await evaluate(`(() => {
      const g = document.createElement('canvas').getContext('2d');
      const width = (font) => ((g.font = 'italic 40px ' + font), g.measureText('λ').width);
      const run = [...find('tycho-slider').shadowRoot.querySelectorAll('.label span')].find((part) => part.textContent === 'r');
      return {
        font: getComputedStyle(run).fontFamily,
        loaded: [...document.fonts].filter((face) => face.family.includes('Tycho Math') && face.status === 'loaded').length,
        canvas: width('"Tycho Math", monospace') !== width('monospace'),
      };
    })()`);
    return (/Tycho Math/.test(symbol.font) && symbol.loaded === 2 && symbol.canvas) || symbol;
  });
  await check('plays on a click, and the frame in the readout advances', async () => {
    await press(PLAY);
    return reaches(`Number(${READOUTS}.at(-1)) > 5`);
  });
  await check('pauses on a click', async () => {
    await press(PLAY);
    return reaches(`!find('tycho-viewer').playing`);
  });
  await check('shows the last member after a drag of the slider, in the readout and in the picture', async () => {
    await press('.thumb', `find('.rail').getBoundingClientRect().right`);
    await page.waitFor(`${READOUTS}[0] === '1.500'`);
    await displays((width) => width > 2.5 * small);
    return true;
  });
  await check('moves no other part', async () => {
    const moved = await evaluate('audit.diff()');
    return moved.length === 0 || moved;
  });
  await check('fetches nothing', async () => {
    const fetched = await evaluate(
      `performance.getEntriesByType('resource').map((entry) => entry.name).filter((name) => /^(https?|file):/.test(name) && !name.endsWith('/favicon.ico'))`,
    );
    return fetched.length === 0 || fetched;
  });
  await check('has no error', async () => {
    const errors = await evaluate('pageErrors');
    return errors.length === 0 || errors;
  });
  const openPhone = async (name) => {
    await page.goto(address(name));
    await driver.session('POST', '/frame', { id: 0 });
    await page.waitFor(SHOWN);
  };
  const toggles = async (open) => {
    await open();
    await displays((width) => width > 50);
    await evaluate('document.fonts.ready.then(() => null)');
    const [device, dark, moon, before] = await evaluate(`[matchMedia('(prefers-color-scheme: dark)').matches, ${DARK}, ${MOON}, ${PLACES}]`);
    await press('.theme-toggle');
    await page.waitFor(`${DARK} !== ${dark} && ${MOON} === '${moon}'`);
    const after = await evaluate(PLACES);
    await open();
    const kept = await evaluate(`${DARK} !== ${dark}`);
    await evaluate(`localStorage.removeItem('tycho-theme')`);
    const moved = before.filter((place, i) => place !== after[i]);
    return (device === dark && kept && moved.length === 0) || { device, dark, kept, moved };
  };
  await check('opens in the theme of the device, and a click of the toggle moves no part and is kept by a reload', () =>
    toggles(async () => {
      await page.goto(address('page.html'));
      await page.waitFor(SHOWN);
    }),
  );
  await check('moves the shadow on the Moon of the toggle during both switches, and back to its place, and not with reduced motion', async () => {
    await page.goto(address('page.html'));
    await page.waitFor(SHOWN);
    const still = await evaluate(`matchMedia('(prefers-reduced-motion: reduce)').matches`);
    const switches = [];
    for (let k = 0; k < 2; k++) {
      await evaluate(`(() => {
        const moon = find('.theme-toggle path:last-child');
        const rest = moon.getAttribute('d');
        window.seen = { live: new Set(), lifted: new Set(), done: false };
        const start = performance.now();
        const look = () => {
          seen.live.add(moon.getAttribute('d'));
          const lifted = document.querySelector('.theme-moon path:last-child');
          if (lifted) seen.lifted.add(lifted.getAttribute('d'));
          seen.done = ${still} ? performance.now() - start > 1500 : seen.live.size > 3 && moon.getAttribute('d') === rest && !lifted;
          if (!seen.done) requestAnimationFrame(look);
        };
        look();
      })()`);
      await press('.theme-toggle');
      await page.waitFor('seen.done');
      switches.push(await evaluate(`[${DARK} ? 'dark' : 'light', seen.live.size, seen.lifted.size]`));
    }
    await evaluate(`localStorage.removeItem('tycho-theme')`);
    const right = ([theme, live, lifted]) => (still ? live === 1 && lifted === 0 : live > 3 && (theme === 'dark' ? lifted > 3 : lifted === 0));
    return (switches[0][0] !== switches[1][0] && switches.every(right)) || switches;
  });
  await check('changes the theme on a click of the toggle at 390 px as well', () => toggles(() => openPhone('alone.html')));
  await check('fits a phone of 390 px, with its Play button on the screen', async () => {
    await openPhone('phone.html');
    const width = await evaluate('document.documentElement.scrollWidth');
    const right = await evaluate(`find(${JSON.stringify(PLAY)}).getBoundingClientRect().right`);
    return (width <= 390 && right > 0 && right <= 390) || { width, right };
  });
  await check('tells the person that a video cannot be exported, in a browser without an encoder', async () => {
    const told = await evaluate(`({ text: find('.why')?.checkVisibility() && find('.why').textContent, disabled: find('.export .disclose').disabled })`);
    return (told.disabled && /^video export is unavailable: ./.test(told.text)) || told;
  });
  const step = async (action, to) => {
    await evaluate(`void setTimeout(() => ${action}, 0)`);
    await page.waitFor(`shown === '${to}'`);
    await evaluate('new Promise((done) => setTimeout(done, 200))');
  };
  const backAndForward = async () => {
    await step('history.back()', 'start');
    await step('history.forward()', '#tyo=one');
  };
  const heard = `events.filter((event) => event.startsWith('hashchange')).length`;
  await check('numbers the entry of a link before its hashchange, which is not sent to the page again by Back and Forward', async () => {
    await page.goto(address('links.html'));
    await press('a');
    await page.waitFor(`shown === '#tyo=one'`);
    const events = await evaluate('events');
    await backAndForward();
    const sent = await evaluate(heard);
    return (events.join() === 'popstate,numbered,hashchange with number,numbered' && sent === 1) || { events, sent };
  });
  await check('undoes and redoes a link with Back and Forward after it was activated twice', async () => {
    await page.goto(`${address('links.html')}?opens`);
    await press('a');
    await page.waitFor(`shown === '#tyo=one'`);
    await press('a');
    await evaluate('new Promise((done) => setTimeout(done, 200))');
    await backAndForward();
    const found = await evaluate(`({ sent: ${heard}, number: history.state?.tychoUndo, hash: location.hash })`);
    return (found.sent === 1 && found.number === 1 && found.hash === '#tyo=one') || found;
  });
} finally {
  await driver.close();
  await server?.close();
  rmSync(folder, { recursive: true, force: true });
}
if (failures.length > 0) process.exitCode = 1;
