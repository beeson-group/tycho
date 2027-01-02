import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { frame, front, waitIn } from './helpers/apply.mjs';
import { C, clean, converge, open, sessionUrl, talk, TEXT } from './helpers/client.mjs';
import { GO, HELD, LIST, MOVED, nameNow, PANE, SHOWN, SLOW_PAGE, tapOn, WATCH_PLACES } from './helpers/history.mjs';
import { post } from './helpers/session.mjs';

let browser;
before(async () => (browser = await launch({ offline: false })));
after(() => browser.close());

const HISTORY = '/.session/history?';
const VERSION = '?version=';
const NAME = '/current/name';
const ROWS = `document.querySelectorAll('${PANE} .timeline [data-key]').length`;
const changes = (n) => `document.querySelectorAll('${PANE} .change').length === ${n}`;
const TOGGLE = `window.BeesonEditor.exec('file.history').then(() => true)`;

async function start(t, size) {
  const server = await talk(t, { env: HELD });
  const page = await open(browser, sessionUrl(server.edit), { name: 'Ann', script: SLOW_PAGE, ...size });
  await converge(server, [page]);
  await nameNow(page, 'Start');
  const write = async (from, to) => {
    writeFileSync(server.file, server.read().replace(from, to));
    await waitIn(page, `function (text) { return ${TEXT}.includes(text); }`, [to], 20_000);
  };
  const hold = (part) => page.evaluate(`window.holdAnswer('${part}')`);
  const release = (part) => page.evaluate(`window.releaseAnswer('${part}')`);
  const settled = async () => {
    await page.evaluate('new Promise((done) => setTimeout(() => done(true), 700))');
    await frame(page);
  };
  const join = async (name) => {
    const { port, base } = server.edit;
    const { token } = (await post(port, `${base}.session/hello`, { name })).json();
    await waitIn(page, `function (name) { return ${C}.known.some((k) => k.name === name); }`, [name], 20_000);
    await frame(page);
    return { tag: (title) => post(port, `${base}.session/history/current/name`, { token, name: title }) };
  };
  await front(page);
  return { page, write, hold, release, settled, join };
}

for (const [where, size] of [['at desktop width', { width: 1280, height: 800 }], ['on a phone', { width: 390, height: 844, mobile: true }]]) {
  test(`${where}, no row of the panel is moved when the versions arrive before the current changes`, { timeout: 180_000 }, async (t) => {
    const { page, write, hold, release, settled, join } = await start(t, size);
    await write('First slide', 'First slide changed');
    await hold(HISTORY);
    await hold(VERSION);
    await page.evaluate(WATCH_PLACES);
    await page.evaluate(TOGGLE);
    await page.waitFor(SHOWN);
    await release(HISTORY);
    await settled();
    await join('Bo');
    await release(VERSION);
    await page.waitFor(`${changes(1)} && ${ROWS} === 2`);
    await settled();
    assert.deepEqual(await page.evaluate(MOVED), []);
    clean(page);
  });

  test(`${where}, no row of the panel is moved when the current changes arrive before the versions`, { timeout: 180_000 }, async (t) => {
    const { page, write, hold, release, settled } = await start(t, size);
    await page.evaluate(TOGGLE);
    await page.waitFor(`${SHOWN} && ${ROWS} === 2`);
    await page.evaluate(TOGGLE);
    await page.waitFor(`!(${SHOWN})`);
    await write('First slide', 'First slide changed');
    await hold(HISTORY);
    await page.evaluate(WATCH_PLACES);
    await page.evaluate(TOGGLE);
    await page.waitFor(`${changes(1)} && ${ROWS} === 2`);
    await settled();
    await release(HISTORY);
    await settled();
    assert.deepEqual(await page.evaluate(MOVED), []);
    clean(page);
  });

  test(`${where}, a new version and the changes that it ends are displayed in one step`, { timeout: 180_000 }, async (t) => {
    const { page, write, hold, release, settled, join } = await start(t, size);
    await write('First slide', 'First slide changed');
    await page.evaluate(TOGGLE);
    await page.waitFor(`${SHOWN} && ${changes(1)} && ${ROWS} === 2`);
    const bo = await join('Bo');
    const steps = `[...window.__places.values()].map((tops) => tops.length)`;
    await hold(NAME);
    await page.evaluate(WATCH_PLACES);
    await tapOn(page, GO);
    await page.waitFor(`${LIST}[1] === 'Slide 1'`);
    await settled();
    await release(NAME);
    await page.waitFor(changes(0));
    await settled();
    assert.deepEqual(await page.evaluate(steps), [2, 2, 1], 'by Tag Version');
    await write('Second slide', 'Second slide changed');
    await page.waitFor(changes(1));
    await settled();
    await page.evaluate(WATCH_PLACES);
    await bo.tag('By Bo');
    await page.waitFor(`${changes(0)} && ${LIST}[1] === 'By Bo'`);
    await settled();
    assert.deepEqual(await page.evaluate(steps), [2, 2, 2, 1], 'by another person');
    clean(page);
  });
}
