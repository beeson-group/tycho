import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pagesOf = async (page) => (await page.send('Target.getTargets')).targetInfos.filter((i) => i.type === 'page').map((i) => i.targetId);

export function dropper(t) {
  const desk = mkdtempSync(join(tmpdir(), 'tycho-talk-drop-'));
  t.after(() => rmSync(desk, { recursive: true, force: true }));
  const path = join(desk, 'notes.txt');
  writeFileSync(path, 'plain words\n');
  return async (page, { x, y }, types = ['dragEnter', 'dragOver', 'drop']) => {
    for (const type of types) await page.send('Input.dispatchDragEvent', { type, x, y, data: { items: [], files: [path], dragOperationsMask: 1 } });
  };
}

export async function stays(page, drop, at, what, { from = at, shown = 'window' } = {}) {
  const addresses = `[location.href, ${shown}.location.href]`;
  const [before, pages] = [await page.evaluate(addresses), await pagesOf(page)];
  await page.evaluate(`(() => {
    window.effects = [];
    for (const type of ['dragenter', 'dragover']) ${shown}.addEventListener(type, (ev) => window.effects.push(ev.defaultPrevented && ev.dataTransfer.dropEffect));
  })()`);
  await drop(page, at);
  await drop(page, at, ['dragEnter', 'drop']);
  assert.deepEqual([...new Set(await page.evaluate('window.effects'))], ['none'], `${what}: the cursor does not show that the drop is refused`);
  await drop(page, from, ['dragEnter', 'dragOver', 'dragOver']);
  await drop(page, at, ['drop']);
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(await pagesOf(page), pages, `${what}: the file is opened in a new tab`);
  assert.deepEqual(await page.evaluate(addresses), before, `${what}: the page is left`);
}
