import assert from 'node:assert/strict';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { clean, converge, HISTORY_KEY, open, sessionUrl, TALK } from './helpers/client.mjs';
import { frames, press } from './helpers/editor.mjs';
import { crafted, HELD, MIN, openPane, PANE, SHOWN } from './helpers/history.mjs';

const COUNT = 40;
const ITEMS = 30;
const ROWS = `[...document.querySelectorAll('${PANE} .list .change')]`;
const DRAWN = `[...document.querySelectorAll('${PANE} .list .change .pic')].filter((p) => p.shadowRoot?.querySelectorAll('li').length === ${ITEMS}).length`;

function changedTalk() {
  const slide = (n) => `<section>\n  <h2>Slide ${n}</h2>\n  <ul>${Array.from({ length: ITEMS }, (_, i) => `<li>Item ${i}</li>`).join('')}</ul>\n</section>\n\n`;
  const at = TALK.indexOf('</div>\n</div>');
  const base = TALK.slice(0, at) + Array.from({ length: COUNT }, (_, n) => slide(n)).join('') + TALK.slice(at);
  const patches = Array.from({ length: COUNT }, (_, n) => base.indexOf(`<h2>Slide ${n}<`) + `<h2>Slide ${n}`.length).map((start) => ({ start, end: start, text: 'x' }));
  const text = patches.reduceRight((t, p) => t.slice(0, p.start) + p.text + t.slice(p.start), base);
  const time = Date.now() - 60 * MIN;
  const lines = [
    { kind: 'base', time, text: base },
    { kind: 'version', id: 'v0', time, authors: [], slides: [], patches: [], marks: [], start: true },
    { kind: 'version', id: 'v1', time: time + 30 * MIN, authors: ['pa'], slides: patches.map((_, n) => n + 3), patches, marks: patches.map((p, n) => ({ start: p.start + n, end: p.start + n + 1, author: 'pa' })) },
  ];
  return { jsonl: `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, text };
}

async function styledIn(page, run) {
  await page.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories: ['devtools.timeline'] } });
  await run();
  const ended = page.next('Tracing.tracingComplete');
  await page.send('Tracing.end');
  const { stream } = await ended;
  let text = '';
  for (let eof = false; !eof;) {
    const part = await page.send('IO.read', { handle: stream, size: 1 << 20 });
    text += part.base64Encoded ? Buffer.from(part.data, 'base64').toString('utf8') : part.data;
    eof = part.eof;
  }
  return JSON.parse(text).traceEvents.filter((e) => e.name === 'UpdateLayoutTree').reduce((n, e) => n + e.args.elementCount, 0);
}

test('only the pictures in view of the list of changed slides are styled when History opens, and no row moves when the list is scrolled', { timeout: 300_000 }, async (t) => {
  const server = await crafted(t, changedTalk(), HELD);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann' });
  await converge(server, [ann]);
  await openPane(ann);
  await ann.waitFor(`${ROWS}.length === ${COUNT} && ${DRAWN} === ${COUNT}`, 60_000);
  const opened = async () => {
    await press(ann, HISTORY_KEY);
    await ann.waitFor(`!(${SHOWN})`);
    await frames(ann);
    return styledIn(ann, async () => {
      await press(ann, HISTORY_KEY);
      await ann.waitFor(SHOWN);
      await frames(ann);
    });
  };
  const styled = await opened();
  const out = await ann.evaluate(`(() => { const box = document.querySelector('${PANE} .list').getBoundingClientRect(); return ${ROWS}.filter((r) => { const b = r.getBoundingClientRect(); return b.bottom < box.top || b.top > box.bottom; }).length; })()`);
  assert.ok(out > COUNT / 2, `only ${out} rows are out of view`);
  const places = `(() => { const list = document.querySelector('${PANE} .list'), top = list.getBoundingClientRect().top - list.scrollTop; return JSON.stringify([list.scrollHeight, ...${ROWS}.map((r) => [r, r.querySelector('.pic')].map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top - top, b.width, b.height].map((v) => Math.round(v * 100) / 100); }))]); })()`;
  const first = await ann.evaluate(places);
  const end = await ann.evaluate(`(() => { const list = document.querySelector('${PANE} .list'); return list.scrollHeight - list.clientHeight; })()`);
  assert.ok(end > 0, 'the list is not scrolled');
  for (let k = 1; k <= 12; k++) {
    await ann.evaluate(`(document.querySelector('${PANE} .list').scrollTop = ${end} * (${k} % 9) / 8, true)`);
    await frames(ann);
    assert.equal(await ann.evaluate(places), first, `the rows are moved at step ${k} of the scroll`);
  }
  await ann.evaluate(`(document.querySelector('${PANE} .list').scrollTop = 0, document.head.append(Object.assign(document.createElement('style'), { textContent: '${PANE} .pic { content-visibility: visible !important; }' })), true)`);
  const whole = await opened();
  assert.ok(whole - styled > (out * ITEMS) / 2, `the style of ${styled} elements is computed, and of ${whole} with every picture`);
  clean(ann);
});
