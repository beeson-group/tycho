import { screen } from 'electron';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { call, editorOf, inDeck, inFront, inPage, place, press, runIn, sleep, until, type Page } from '../stand-in.ts';

const SETTLED_MS = 11_500;
const LETTERS = 50;
const SLIDES = 20;
const OPEN = `function (folder) {
  return fetch('/api/device/open', { method: 'POST', headers: { 'content-type': 'application/json', 'x-slides-app': '1' }, body: JSON.stringify({ folder }) }).then((r) => r.json()).then((d) => d.id);
}`;
const INTERVAL = `new Promise((done) => { const at = []; const next = (t) => (at.push(t), at.length > 120 ? done((at.at(-1) - at[0]) / 120) : requestAnimationFrame(next)); requestAnimationFrame(next); })`;
const FRAMES = `(() => { const at = []; let on = true; const next = (t) => { at.push(t); if (on) requestAnimationFrame(next); }; requestAnimationFrame(next); window.stopFrames = () => ((on = false), at); })()`;
const CARET = `(async () => {
  for (let n = 1; n < document.querySelectorAll('.reveal .slides > section').length; n++) {
    Reveal.slide(n);
    await new Promise((done) => setTimeout(done, 60));
    const p = [...Reveal.getCurrentSlide().querySelectorAll('p')].find((e) => e.isContentEditable && e.lastChild?.nodeType === 3 && e.getBoundingClientRect().height > 0);
    p?.focus();
    if (p) getSelection().collapse(p.lastChild, p.lastChild.length);
    if (p && document.activeElement === p) return true;
  }
  return false;
})()`;
const ONE_SCREEN = `Object.defineProperty(screen, 'isExtended', { configurable: true, value: false }), (Element.prototype.requestFullscreen = async () => {}), true`;
const SHOWN = `!!document.querySelector('.beeson-edit-show iframe.finished')`;

const slow = async ({ webContents: { debugger: tools } }: Page, rate: number) => {
  if (!tools.isAttached()) tools.attach('1.3');
  await tools.sendCommand('Emulation.setCPUThrottlingRate', { rate });
};
async function frames(name: string, on: (code: string) => Promise<unknown>, interval: number, run: () => Promise<unknown>) {
  await on(FRAMES);
  await sleep(200);
  await run();
  await sleep(200);
  const at = (await on(`window.stopFrames()`)) as number[];
  const gaps = at.slice(1).map((t, i) => t - at[i]!);
  console.log(`  ${name}: ${gaps.filter((gap) => gap > 1.5 * interval).length} late of ${gaps.length}, longest ${Math.max(...gaps).toFixed(1)} ms`);
}

void runIn(async (desktop) => {
  const { window, home, cached } = desktop;
  const { bounds, displayFrequency } = screen.getAllDisplays().sort((a, b) => b.displayFrequency - a.displayFrequency)[0]!;
  window.setBounds({ x: bounds.x + 40, y: bounds.y + 40, width: 1440, height: 900 });
  const folder = join(place, 'talk');
  cpSync(process.env.TYCHO_DESKTOP_TEST_TALK!, folder, { recursive: true });
  const id = await call<string>(home, OPEN, folder);
  await home.webContents.loadURL(`${desktop.origin()}/`);
  cached.open(id);
  await until(() => inFront(desktop) === 'talk', 'the talk in front', 60_000);
  await editorOf(window);
  await sleep(SETTLED_MS);
  const inEditor = (code: string) => inDeck(window, code);
  const inHome = (code: string) => inPage(home, code);
  const interval = await inDeck<number>(window, INTERVAL);
  console.log(`display ${displayFrequency} Hz, a frame of the editor every ${interval.toFixed(2)} ms`);
  await inEditor(ONE_SCREEN);
  for (const rate of [1, 4]) {
    console.log(`processor slowed ${rate} times`);
    if (!(await inEditor(CARET))) throw new Error('no text can be typed in');
    for (const page of [window, home]) await slow(page, rate);
    await sleep(500);
    await frames(`typing ${LETTERS} letters`, inEditor, interval, async () => {
      for (let n = 0; n < LETTERS; n++) {
        window.webContents.sendInputEvent({ type: 'char', keyCode: n % 7 ? 'a' : ' ' });
        await sleep(100);
      }
    });
    await frames(`${SLIDES} slides or steps forward`, inEditor, interval, () =>
      inEditor(`(async () => { for (let n = 0; n < ${SLIDES}; n++) { Reveal.next(); await new Promise((done) => setTimeout(done, 100)); } })()`),
    );
    await frames('the start of Present', inEditor, interval, async () => {
      await inEditor(`window.BeesonEditor.exec('file.present').catch(() => {}), true`);
      await until(() => inEditor(SHOWN), 'the show', 60_000);
    });
    await inEditor(`window.focus(), true`);
    for (const type of ['keyDown', 'keyUp'] as const) window.webContents.sendInputEvent({ type, keyCode: 'Escape' });
    await until(() => inEditor(`!document.querySelector('.beeson-edit-show')`), 'the end of the show');
    cached.home();
    await sleep(400);
    await frames('the menu of a talk on the home page', inHome, interval, async () => {
      for (let n = 0; n < 6; n++) {
        await press(home, '.tile .more');
        await sleep(120);
      }
    });
    cached.open(id);
    await until(() => inFront(desktop) === 'talk', 'the talk in front');
    for (const page of [window, home]) await slow(page, 1);
  }
});
