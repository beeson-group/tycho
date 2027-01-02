import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { C, ONLINE, open, sessionUrl, talk, TALK } from './helpers/client.mjs';
import { click } from './helpers/editor.mjs';
import { managed } from './helpers/managed.mjs';

const ENTRIES = `${C}.app.commands.list().filter((c) => c.menu?.submenu === 'Export To').map((c) => c.label)`;
const EXPORT = `document.querySelector('dialog.export-html[open] button[value="export"]')`;
const RECORD = `
window.__downloads = [];
HTMLAnchorElement.prototype.click = function () { window.__downloads.push(this.download); };
if (window !== top) window.addEventListener('message', async (ev) => {
  if (ev.data?.type !== 'test:run') return;
  let value = null;
  try { value = await (0, eval)(ev.data.code); } catch {}
  ev.source.postMessage({ type: 'test:ran', id: ev.data.id, value }, '*');
});`;

async function framed(t, browser, url) {
  const host = createServer((_, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<!doctype html><style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style><iframe src="${url}"></iframe>`));
  await new Promise((done) => host.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => (host.closeAllConnections(), host.close(done))));
  const page = await open(browser, `http://127.0.0.1:${host.address().port}/`, { ready: false, script: RECORD });
  const run = (code) => page.evaluate(`new Promise((done) => {
    const id = Math.random();
    const heard = (ev) => ev.data?.type === 'test:ran' && ev.data.id === id && (removeEventListener('message', heard), done(ev.data.value));
    addEventListener('message', heard);
    setTimeout(() => done(null), 1000);
    document.querySelector('iframe').contentWindow.postMessage({ type: 'test:run', id, code: ${JSON.stringify(code)} }, '*');
  })`);
  const until = async (code) => {
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((done) => setTimeout(done, 50))) if (await run(code)) return;
    throw new Error(`timed out waiting for ${code} in the frame`);
  };
  await until(`window.BeesonEditor ? ${ONLINE} : false`);
  await page.evaluate(`(document.querySelector('iframe').contentWindow.postMessage({ type: 'slides:app', title: 'A talk', shown: ['exports'] }, '*'), true)`);
  await until(`${ENTRIES}.includes('On the Server…')`);
  return { page, run, until };
}

const exportHtml = async (page, run, until) => {
  await run(`void window.BeesonEditor.exec('file.export.html').catch((e) => ${C}.app.fail(e))`);
  await until(`!!${EXPORT}`);
  await click(page, await run(`(() => { const r = ${EXPORT}.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`));
  await until(`!!${C}.app.note`);
  return run(`({ note: ${C}.app.note, downloads: window.__downloads })`);
};

test('in a frame of another origin, Editable HTML is downloaded, and PowerPoint is exported on the server or by the desktop app', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const { edit } = await managed(t, TALK);
  const { page, run, until } = await framed(t, browser, edit);
  await t.test('Editable HTML', async () => assert.deepEqual(await exportHtml(page, run, until), { note: { text: 'A copy of the deck is in your downloads', warn: false }, downloads: ['index.html'] }));
  await t.test('the entries of Export To', async () => {
    assert.equal(await run(`fetch('.session/pptx').then((r) => r.status)`), 404);
    const entries = await run(ENTRIES);
    assert.ok(!entries.includes('PowerPoint…'), entries.join(', '));
    for (const label of ['PDF…', 'Editable HTML…', 'On the Server…']) assert.ok(entries.includes(label), `${label} in ${entries.join(', ')}`);
  });
  await t.test('the desktop app, which makes the file on the device, has the entry PowerPoint', async () => {
    await page.evaluate(`(document.querySelector('iframe').contentWindow.postMessage({ type: 'slides:app', title: 'A talk', shown: ['exports'], exportTo: true }, '*'), true)`);
    await until(`!!${C}.app.exportTo`);
    const entries = await run(ENTRIES);
    assert.ok(entries.includes('PowerPoint…'), entries.join(', '));
  });
});

test('without a frame, Editable HTML asks for a file, and PowerPoint is an entry', { timeout: 120_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  const page = await open(browser, sessionUrl(server.edit), { script: `${RECORD}
window.__asked = [];
window.showSaveFilePicker = (options) => (window.__asked.push(options.suggestedName), Promise.reject(new DOMException('', 'AbortError')));` });
  assert.ok((await page.evaluate(ENTRIES)).includes('PowerPoint…'));
  await page.evaluate(`void window.BeesonEditor.exec('file.export.html')`);
  await page.waitFor(`!!${EXPORT}`);
  await page.evaluate(`(${EXPORT}.click(), true)`);
  await page.waitFor('window.__asked.length > 0');
  assert.deepEqual(await page.evaluate('[window.__asked, window.__downloads]'), [['index.html'], []]);
});
