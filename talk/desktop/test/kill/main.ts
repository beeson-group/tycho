import { app } from 'electron';
import { startDesktop, type Desktop } from '../../app.ts';
import { editorOf, inDeck, inFront, inPage, makeTalk, sleep, system, until } from '../stand-in.ts';

const WORDS = 40;
const LETTERS = 6;
const LETTER_MS = 45;
const WORD_MS = 450;
const TYPED = `document.querySelector('.reveal .slides > section:not(.title) p')`;
const CARET = `(() => {
  const p = ${TYPED};
  if (!p?.isContentEditable || p.closest("[inert]")) return window.Reveal.slide(1), false;
  p.focus();
  getSelection().collapse(p.lastChild, p.lastChild.length);
  return document.activeElement === p;
})()`;
const WATCH = `(() => {
  const p = ${TYPED};
  let last = '';
  const look = () => {
    const state = document.querySelector('.beeson-edit-titlebar .doc .state')?.textContent ?? '';
    if (state.startsWith('Saved') && p.textContent !== last) console.info('displayed as saved: ' + (last = p.textContent));
    requestAnimationFrame(look);
  };
  look();
})()`;

const say = (line: object) => process.stdout.write(`${JSON.stringify(line)}\n`);

async function openTalk(desktop: Desktop, id: string): Promise<void> {
  desktop.cached.open(id);
  await until(() => inFront(desktop) === 'talk' && desktop.window.webContents.getURL().endsWith(id), 'the talk in front');
  await editorOf(desktop.window);
}

async function type(desktop: Desktop): Promise<void> {
  const { window, home } = desktop;
  await openTalk(desktop, await makeTalk(home, 'Killed'));
  window.webContents.on('console-message', ({ message }) => {
    const [, saved] = /^displayed as saved: (.*)$/s.exec(message) ?? [];
    if (saved !== undefined) say({ saved });
  });
  await until(() => inDeck(window, CARET), 'the caret in the text');
  await inDeck(window, WATCH);
  for (let n = 0; n < WORDS * LETTERS; n++) {
    window.webContents.sendInputEvent({ type: 'char', keyCode: String.fromCharCode(97 + (n % 26)) });
    await sleep((n + 1) % LETTERS ? LETTER_MS : WORD_MS);
  }
}

async function read(desktop: Desktop): Promise<void> {
  const { window, home } = desktop;
  const [{ id }] = await inPage<{ id: string }[]>(home, `fetch('/api/projects').then((r) => r.json()).then((d) => d.projects)`);
  await openTalk(desktop, id!);
  say({ text: await inDeck<string>(window, `${TYPED}.textContent`) });
}

startDesktop(system)
  .then(process.env.TYCHO_DESKTOP_TEST_KILL === 'type' ? type : read)
  .catch((e: Error) => {
    process.stderr.write(`${e.stack}\n`);
    process.exitCode = 1;
  })
  .finally(() => app.quit());
