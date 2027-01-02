import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { clean, converge, open, sessionUrl, TALK, talk } from './helpers/client.mjs';
import { LIVE_THUMBS } from './helpers/editor.mjs';
import { HELD, nameNow, PANE, tapOn } from './helpers/history.mjs';

const ROWS = `[...document.querySelectorAll('${PANE} .list .change')]`;

const COLORS = ['bg', 'text', 'subtle', 'muted', 'line', 'violet', 'accent'];
const colorsOf = (el) => `${JSON.stringify(COLORS)}.map((c) => getComputedStyle(${el}).getPropertyValue('--' + c)).join()`;

const slide = (heading, attributes = '') => `<section${attributes}>\n  <h2>${heading}</h2>\n</section>`;

async function started(t, more, size = {}) {
  const server = await talk(t, { deck: TALK.replace('</div>\n</div>', `${more}\n\n</div>\n</div>`), env: HELD });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const ann = await open(browser, sessionUrl(server.edit), { name: 'Ann', script: LIVE_THUMBS, ...size });
  await converge(server, [ann]);
  await nameNow(ann, 'Start');
  const write = (from, to) => {
    assert.ok(server.read().includes(from));
    writeFileSync(server.file, server.read().replace(from, to));
  };
  const shown = (rows) => ann.waitFor(`JSON.stringify(${ROWS}.map((r) => [r.querySelector('.kind').textContent, r.querySelector('.name').textContent, r.querySelector('.what').textContent, r.querySelector('.pic').shadowRoot?.querySelector('h2')?.textContent])) === ${JSON.stringify(JSON.stringify(rows.map(([kind, number, title]) => [kind, `Slide ${number}`, title, title])))}`, 60_000);
  return { server, ann, write, shown };
}

for (const [where, size] of [['at desktop width', { width: 1280, height: 800 }], ['on a phone', { width: 390, height: 844, mobile: true }]]) {
  test(`${where}, the pictures show a changed slide, a vertical slide, a deleted slide, and a slide that is changed while History is open`, { timeout: 180_000 }, async (t) => {
    const stack = `<section>\n${['Down one', 'Down two'].map((h) => slide(h)).join('\n')}\n</section>`;
    const { server, ann, write, shown } = await started(t, [slide('Gone'), slide('Three'), stack].join('\n\n'), size);
    write(slide('Gone'), '');
    write('Down two', 'Down two now');
    write('<h2>One', '<h2>One now');
    await converge(server, [ann]);
    await ann.evaluate(`window.BeesonEditor.exec('file.history').then(() => true)`);
    await shown([['M', 1, 'One now'], ['D', 3, 'Gone'], ['M', 5, 'Down two now']]);
    write('Three', 'Three now');
    await shown([['M', 1, 'One now'], ['D', 3, 'Gone'], ['M', 3, 'Three now'], ['M', 5, 'Down two now']]);
    write('Three now', 'Three again');
    await shown([['M', 1, 'One now'], ['D', 3, 'Gone'], ['M', 3, 'Three again'], ['M', 5, 'Down two now']]);
    const seen = [];
    for (const theme of ['dark', 'light']) {
      const deck = await ann.evaluate(`(document.documentElement.dataset.theme = '${theme}', ${colorsOf('document.documentElement')})`);
      const pictures = await ann.evaluate(`${ROWS}.map((r) => ${colorsOf("r.querySelector('.pic').shadowRoot.querySelector('.beeson-thumb')")})`);
      assert.deepEqual(pictures, [deck, deck, deck, deck], `the colors of a picture are not those of the ${theme} talk`);
      seen.push(deck);
    }
    assert.notEqual(seen[0], seen[1]);
    clean(ann);
  });
}

