import { app } from 'electron';
import assert from 'node:assert/strict';
import { openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Update } from '../../../app/web/src/desktop.ts';
import type { Desktop } from '../../app.ts';
import { isSquirrelEvent } from '../../squirrel.ts';

const releases = process.env.TYCHO_DESKTOP_TEST_RELEASES;
const EDIT = ' Written right before the install.';
const SENT_MS = 300;
const CARET_AT_END = `(() => {
  const text = [...document.querySelectorAll('.reveal .slides p')].find((p) => p.textContent.includes('Start editing here.'));
  const { h, v } = Reveal.getIndices(text.closest('.slides section'));
  Reveal.slide(h, v);
  text.focus();
  getSelection().selectAllChildren(text);
  getSelection().collapseToEnd();
  return document.activeElement === text;
})()`;
app.setActivationPolicy?.('accessory');

async function editAtTheEnd(desktop: Desktop) {
  const { block, dir, editorOf, inDeck, makeTalk, sleep, until } = await import('../stand-in.ts');
  const { window, home, cached } = desktop;
  cached.open(await makeTalk(home, 'Edited'));
  await editorOf(window);
  await until(() => inDeck(window, CARET_AT_END), 'the caret in the text');
  const file = join(dir, 'data', 'talks', 'talk-edited', 'index.html');
  return async () => {
    const isTyped = await inDeck(window, `document.execCommand('insertText', false, '${EDIT}')`);
    assert.ok(isTyped && !readFileSync(file, 'utf8').includes(EDIT), 'the edit is not written yet');
    process.stdout.write(`${JSON.stringify({ edited: file, text: EDIT })}\n`);
    if (!process.env.TYCHO_DESKTOP_TEST_BLOCKED) return;
    await sleep(SENT_MS);
    await block(window);
  };
}

function keepUpdateProgramBusy() {
  try {
    openSync(join(process.execPath, '..', '..', 'Update.exe'), 'r+');
  } catch {}
}

async function updateItself() {
  const [{ startDesktop }, { system, trustReleaseServer }, { createUpdate, restartUpdated }] = await Promise.all([
    import('../../app.ts'),
    import('../stand-in.ts'),
    import('../../update.ts'),
  ]);
  const desktop = await startDesktop(system);
  trustReleaseServer();
  let isRefused = false;
  const changed = ({ status }: Update) => {
    process.stdout.write(`${JSON.stringify({ status })}\n`);
    if (status === 'failed' || (status === 'installFailed' && isRefused)) return app.quit();
    if (status !== 'installFailed') return;
    isRefused = true;
    void install();
  };
  let edit = async () => {};
  const restart = () =>
    void edit().then(() => {
      if (process.platform === 'win32') keepUpdateProgramBusy();
      restartUpdated();
    });
  const { check, download, install } = createUpdate(changed, { releases, restart });
  if ((await check()).status === 'none') return app.quit();
  [, edit] = await Promise.all([download(), editAtTheEnd(desktop)]);
  await install();
}

if (isSquirrelEvent(process.argv[1])) app.exit(0);
else if (releases)
  updateItself().catch((e: Error) => {
    process.stderr.write(`${e.stack}\n`);
    app.exit(1);
  });
else {
  writeFileSync(join(process.resourcesPath, '..', '..', '..', 'started'), app.getVersion());
  app.exit(0);
}
