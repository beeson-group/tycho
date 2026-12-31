import { app } from 'electron';
import assert from 'node:assert/strict';
import { startDesktop, type Desktop } from '../../app.ts';
import { calls, deckFrame, editorOf, inDeck, inFront, inPage, press, sleep, system, traced, until } from '../stand-in.ts';

const LETTER_MS = 100;
const ALONE_MS = 8000;
const AROUND_MS = 1000;
const WORD = 'letter ';
const TRACED = ['toplevel', 'disabled-by-default-devtools.timeline', '__metadata'];

const at = (all: number[], share: number) => [...all].sort((a, b) => a - b)[Math.min(all.length - 1, Math.floor(all.length * share))] ?? NaN;
const spread = (all: number[]) =>
  `${all.length} of them, median ${at(all, 0.5).toFixed(1)}, 95 % ${at(all, 0.95).toFixed(1)}, longest ${at(all, 1).toFixed(1)} ms`;

let nth = 0;
function asked<T>(name: string): Promise<T> {
  const id = nth++;
  return new Promise((done) => {
    const listen = (message: { id: number; answer: T }) => {
      if (message.id !== id) return;
      process.off('message', listen);
      done(message.answer);
    };
    process.on('message', listen);
    process.send!({ id, name });
  });
}

const CARET = `(() => {
  const p = [...Reveal.getCurrentSlide().querySelectorAll('p')].find((e) => e.isContentEditable && e.lastChild?.nodeType === 3);
  p?.focus();
  getSelection().collapse(p.lastChild, p.lastChild.length);
  return document.activeElement === p;
})()`;
const CONFIRMED = `(() => { const all = performance.getEntriesByType('resource').filter((e) => new URL(e.name).pathname.endsWith('/op')).map((e) => e.duration); performance.clearResourceTimings(); return all; })()`;

const SECOND_WINDOW = `(async () => {
  const ask = (route, body) => fetch('.session/' + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const { token, client, v, text } = await ask('hello', { name: 'Second' });
  const patches = [...text.matchAll(/<h2>Slide [1-9]\\d*<\\/h2>\\s*<p>[^<.]*/g)].map((m) => ({ start: m.index + m[0].length, end: m.index + m[0].length, text: ' second' }));
  const answer = await ask('op', { token, client, seq: 1, base: v, patches });
  await ask('bye', { token });
  if (!answer.ok || patches.length !== 99) throw new Error(JSON.stringify([answer, patches.length]));
})()`;

async function measured(desktop: Desktop, name: string, work: () => Promise<unknown>) {
  const { window } = desktop;
  await inDeck(window, `performance.setResourceTimingBufferSize(100000), performance.clearResourceTimings()`);
  let [letters, busy] = [0, true];
  const traceEvents = await traced(window, TRACED, async () => {
    const typing = (async () => {
      for (const began = performance.now(); busy; await sleep(Math.max(0, began + letters * LETTER_MS - performance.now())))
        window.webContents.sendInputEvent({ type: 'char', keyCode: WORD[letters++ % WORD.length]! });
    })();
    try {
      await work();
    } finally {
      busy = false;
      await typing;
    }
  });
  const tasks = (pid: number, thread: string) => {
    const tid = traceEvents.find((e) => e.name === 'thread_name' && e.pid === pid && e.args.name === thread)?.tid;
    return traceEvents.filter((e) => e.name.endsWith('RunTask') && e.pid === pid && e.tid === tid && e.dur !== undefined).map((e) => e.dur! / 1000);
  };
  const drawn = tasks(deckFrame(window)!.osProcessId, 'CrRendererMain');
  const main = tasks(process.pid, 'CrBrowserMain');
  const confirmed = await inDeck<number[]>(window, CONFIRMED);
  console.log(`${name}: ${letters} letters`);
  console.log(`  confirmed: ${spread(confirmed)}`);
  console.log(`  tasks of the page: ${spread(drawn)}, longer than 8 ms ${drawn.filter((ms) => ms > 8).length}`);
  console.log(`  tasks of the main process: ${spread(main)}, longer than 8 ms ${main.filter((ms) => ms > 8).length}`);
}

startDesktop(system)
  .then(async (desktop) => {
    const { window, home } = desktop;
    await press(home, '.me');
    await press(home, '.menu [role=menuitem]', 'Sign In…');
    const asks = await until(() => calls.find(([name]) => name === 'external'), 'the page of GitHub');
    await (await fetch(String(asks![1]))).text();
    await until(() => inPage(home, `document.querySelectorAll('.tile .title').length === 1`), 'the talk to arrive');
    await press(home, '.tile .thumb');
    await until(() => inFront(desktop) === 'talk', 'the talk in front');
    await editorOf(window);
    await sleep(6000);
    const slide = await inDeck<number>(
      window,
      `(() => { const all = [...document.querySelectorAll('.reveal .slides > section')]; Reveal.slide(all.findIndex((s) => s.querySelector('h2')?.textContent === 'Slide 0')); return all.length; })()`,
    );
    await sleep(1000);
    assert.ok(await inDeck(window, CARET), 'no text can be typed in');
    console.log(`${slide} slides, ${(await asked<number>('size')) / 1e6} MB`);
    const words = () => inDeck<number>(window, `new Set(document.querySelector('.reveal .slides').textContent.match(/ word\\d+/g)).size`);
    const there = (all: number) => until(async () => (await words()) === all, 'the changes');
    await measured(desktop, 'typing alone', () => sleep(ALONE_MS));
    await measured(desktop, 'typing while a second window without sync edits 99 slides at once', async () => {
      await sleep(AROUND_MS);
      await inDeck(window, SECOND_WINDOW);
      await until(
        async () => (await inDeck<number>(window, `document.querySelector('.reveal .slides').textContent.split(' second').length`)) === 100,
        'the edit',
      );
      await sleep(AROUND_MS);
    });
    await measured(desktop, 'typing while 300 changes arrive one by one', async () => there(await asked<number>('changes')));
    await asked('shut');
    await asked('changes');
    await measured(desktop, 'typing while 300 changes arrive at once', async () => {
      await there(await asked<number>('open'));
      await sleep(AROUND_MS);
    });
  })
  .catch((e: Error) => {
    console.log(e.stack);
    process.exitCode = 1;
  })
  .finally(() => app.quit());
