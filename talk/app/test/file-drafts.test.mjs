import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch } from '../../scripts/chrome.mjs';
import { click } from '../../test/helpers/editor.mjs';
import { call, openTalk, rig } from './helpers/history.mjs';

let browser;
before(async () => (browser = await launch({ offline: false })));
after(() => browser.close());

const TIME = { timeout: 120_000 };
const FILE = 'preamble.tex';
const FILES_ICON = `document.querySelector('.beeson-edit-bottom .dock.left:not(.waiting)')`;
const MENU = `document.querySelector('.beeson-edit-menubar button')`;
const BACK = `[...document.querySelectorAll('.beeson-edit-menu .item')].find((b) => b.textContent.startsWith('Back to the talks'))`;
const ROW = `document.querySelector('.beeson-file-tree .row[data-path="${FILE}"]')`;
const TEXT = `document.querySelector('.file-view .cm-content')`;
const NOTE = `document.querySelector('.file-view .note')`;
const SAVE = `document.querySelector('.file-view button.save')`;
const PLACES = `[...document.querySelectorAll('.file-view, .file-view header, .file-view button, .file-view .code, .file-view .cm-line')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, e.matches('.cm-line') ? 0 : r.width, r.height]; })`;
const TILE = (title) => `document.querySelector('.tile .thumb[aria-label="Open ${title}"]')`;
const NO_PAUSE = `(() => { const later = window.setTimeout; window.setTimeout = (run, ms, ...given) => (ms === 1000 ? 0 : later(run, ms, ...given)); })()`;
const ASKS = `(() => { const ev = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(ev); return ev.defaultPrevented; })()`;

async function until(probe, what, ms = 10_000) {
  for (const end = Date.now() + ms; !(await probe()); await new Promise((done) => setTimeout(done, 50))) assert.ok(Date.now() < end, what);
}

async function twoTalks(t, { mobile = false } = {}) {
  const talk = await rig(t, { connected: false, title: 'Main' });
  const made = await call(talk.app.url, '/api/projects', { method: 'POST', cookie: talk.cookie, body: { title: 'Other', template: 'blank' } });
  const other = { id: made.data.project.id, file: join(talk.app.pool.projectDir(made.data.project.id), FILE) };
  const file = join(talk.dir, FILE);
  for (const path of [file, other.file]) writeFileSync(path, 'First line\n');
  const at = await openTalk(browser, { ...talk, url: `${talk.app.url}/project/${other.id}` }, mobile ? { width: 390, height: 844, mobile } : {});
  const { page } = at;
  const asked = [];
  void (async () => {
    for (;;) {
      const { type } = await page.next('Page.javascriptDialogOpening', TIME.timeout);
      asked.push(type);
      await page.send('Page.handleJavaScriptDialog', { accept: true });
    }
  })().catch(() => {});
  const home = async () => {
    await at.run(`${MENU}.click()`);
    await at.until(`!!${BACK}`);
    await at.run(`${BACK}.click()`);
  };
  const fromList = async (title) => {
    await page.waitFor(`!!${TILE(title)}`);
    await page.evaluate(`${TILE(title)}.click()`);
  };
  const openFile = async () => {
    await at.until(`!!${FILES_ICON}`, 30_000);
    await at.run(`${FILES_ICON}.getAttribute("aria-expanded") === "true" || ${FILES_ICON}.click()`);
    await page.waitFor(`!!${ROW}`);
    await page.evaluate(`${ROW}.click()`);
    await page.waitFor(`!!${TEXT}`);
  };
  const type = async (text) => {
    await click(page, await page.evaluate(`(() => { const r = ${TEXT}.querySelector('.cm-line').getBoundingClientRect(); return { x: r.left + 1, y: r.top + r.height / 2 }; })()`));
    await page.send('Input.insertText', { text });
    await page.waitFor(`${TEXT}.textContent.includes('${text}')`);
  };
  const read = (path = file) => readFileSync(path, 'utf8');
  await home();
  await fromList('Main');
  await openFile();
  return { ...at, talk, other, file, asked, home, fromList, openFile, type, read };
}

const JUMP = `new Promise((done) => { addEventListener('popstate', () => requestAnimationFrame(() => requestAnimationFrame(() => done(!!document.querySelector('.file-view')))), { once: true }); history.go(-2); })`;

const WAYS = {
  'the home button': { leave: (at) => at.home() },
  'Back in the browser': { leave: (at) => at.page.evaluate('history.back()') },
  'another talk': { leave: (at) => at.page.evaluate(JUMP), next: true },
  'a reload': { leave: (at) => at.page.send('Page.reload'), asks: true },
  'a closed tab': { leave: (at) => at.page.send('Page.close').catch(() => {}), asks: true, closes: true },
};

for (const [way, { leave, next, asks, closes }] of Object.entries(WAYS)) {
  test(`text typed into a file is not lost by ${way}`, TIME, async (t) => {
    const at = await twoTalks(t);
    assert.equal(await at.page.evaluate(ASKS), false, 'a file that was only opened asks nothing');
    await at.page.evaluate(NO_PAUSE);
    await at.type('Typed ');
    const open = await leave(at);
    if (next) assert.equal(open, false, 'the file of the first talk stays open in the other talk');
    await until(() => at.read() === 'Typed First line\n', `the text to be saved, the file contains ${JSON.stringify(at.read())}`);
    assert.deepEqual(at.asked, asks ? ['beforeunload'] : []);
    assert.equal(at.read(at.other.file), 'First line\n');
    if (closes) return;
    if (next) {
      await at.openFile();
      assert.equal(await at.page.evaluate(`${TEXT}.textContent`), 'First line');
    }
    await at.page.waitFor(`!${ASKS}`);
  });

  test(`a file that was saved by itself is left without a question by ${way}`, TIME, async (t) => {
    const at = await twoTalks(t);
    await at.type('Typed ');
    await at.page.waitFor(`${NOTE}?.textContent === 'Saved ${FILE}' && ${SAVE}.disabled`);
    assert.equal(at.read(), 'Typed First line\n');
    assert.equal(await at.page.evaluate(ASKS), false);
    await leave(at);
    if (!closes) await at.page.waitFor(`!${TEXT}`);
    assert.deepEqual(at.asked, []);
    assert.equal(at.read(), 'Typed First line\n');
  });
}

const PUTS = `(() => { const real = window.fetch; window.sent = []; window.fetch = (url, init) => (init?.method === 'PUT' && window.sent.push(init.keepalive) && window.put ? window.put(() => real(url, init)) : real(url, init)); })()`;
const FAILS = `window.put = () => Promise.reject(new TypeError('Failed to fetch'))`;
const LOSES_THE_ANSWER = `window.put = (send) => { window.put = null; return send().then(() => Promise.reject(new TypeError('Failed to fetch'))); }`;
const ANSWERS_LATE = `window.put = (send) => { window.put = null; const sent = send(); return new Promise((done) => (window.release = () => done(sent))); }`;
const CHANGED = `${FILE} was changed by someone else since you opened it. Copy your text, open the file again, and redo your change.`;

test('a file that someone else changed is not overwritten, and the own text is kept until the page is loaded again', TIME, async (t) => {
  const at = await twoTalks(t);
  writeFileSync(at.file, 'Their line\n');
  const places = await at.page.evaluate(PLACES);
  await at.type('Typed ');
  await at.page.waitFor(`${NOTE}?.textContent === ${JSON.stringify(CHANGED)}`);
  assert.deepEqual(await at.page.evaluate(PLACES), places, 'the note moves another part');
  await at.home();
  await at.fromList('Main');
  await at.openFile();
  await at.page.waitFor(`${NOTE}?.textContent === ${JSON.stringify(CHANGED)}`);
  assert.equal(await at.page.evaluate(`${TEXT}.textContent`), 'Typed First line');
  assert.equal(at.read(), 'Their line\n');
  await at.page.send('Page.reload');
  await at.openFile();
  assert.deepEqual(at.asked, ['beforeunload']);
  assert.equal(await at.page.evaluate(`${TEXT}.textContent`), 'Their line');
  assert.equal(at.read(), 'Their line\n');
});

test('text that could not be saved is kept while the talk is closed, and is saved when its file is opened again', TIME, async (t) => {
  const at = await twoTalks(t);
  await at.page.evaluate(`${PUTS}; ${FAILS}`);
  await at.type('Typed ');
  await at.home();
  await at.page.waitFor(`!!${TILE('Main')}`);
  assert.equal(await at.page.evaluate(ASKS), true);
  assert.equal(at.read(), 'First line\n');
  await at.page.evaluate('window.put = null');
  await at.fromList('Main');
  await at.openFile();
  await at.page.waitFor(`${NOTE}?.textContent === 'Saved ${FILE}'`);
  assert.equal(await at.page.evaluate(`${TEXT}.textContent`), 'Typed First line');
  assert.equal(at.read(), 'Typed First line\n');
  assert.equal(await at.page.evaluate(ASKS), false);
});

test('a save whose answer was lost is not taken for a change by someone else, also when more is typed', TIME, async (t) => {
  const at = await twoTalks(t);
  await at.page.evaluate(`${PUTS}; ${LOSES_THE_ANSWER}`);
  await at.type('One ');
  await at.page.waitFor(`${NOTE}?.classList.contains('error')`);
  assert.equal(at.read(), 'One First line\n');
  await at.page.evaluate(FAILS);
  await at.type('Two ');
  await at.page.waitFor('window.sent.length === 2');
  await at.page.evaluate('window.put = null');
  await at.type('Three ');
  await at.page.waitFor(`${NOTE}?.textContent === 'Saved ${FILE}'`);
  assert.equal(at.read(), 'Three Two One First line\n');
  assert.equal(await at.page.evaluate(ASKS), false);
});

test('text typed during a save is saved after it, also when the talk is left', TIME, async (t) => {
  const at = await twoTalks(t);
  await at.page.evaluate(`${PUTS}; ${ANSWERS_LATE}`);
  await at.type('One ');
  await until(() => at.read() === 'One First line\n', 'the first text to be saved');
  await at.type('Two ');
  await at.home();
  await at.page.waitFor(`!!${TILE('Main')}`);
  await at.page.evaluate('window.release()');
  await until(() => at.read() === 'Two One First line\n', `both texts to be saved, the file contains ${JSON.stringify(at.read())}`);
  await at.page.waitFor(`!${ASKS}`);
});

test('a save outlives the page, and a file that is too large for this is saved as well', TIME, async (t) => {
  const at = await twoTalks(t);
  const long = `First line\n${'%'.repeat(60_000)}\n`;
  writeFileSync(at.other.file, long);
  await at.page.evaluate(PUTS);
  await at.type('Typed ');
  await at.home();
  await at.fromList('Other');
  await at.openFile();
  await at.type('Typed ');
  await until(() => at.read(at.other.file) === `Typed ${long}`, 'the large file to be saved');
  assert.equal(at.read(), 'Typed First line\n');
  assert.deepEqual(await at.page.evaluate('window.sent'), [true, false]);
});

test('on a phone the text is saved at once when the page goes to the background', TIME, async (t) => {
  const at = await twoTalks(t, { mobile: true });
  await at.page.evaluate(NO_PAUSE);
  const places = await at.page.evaluate(PLACES);
  await at.type('Typed ');
  await at.page.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  await until(() => at.read() === 'Typed First line\n', 'the text to be saved');
  await at.page.waitFor(`${NOTE}?.textContent === 'Saved ${FILE}' && !${ASKS}`);
  assert.deepEqual(await at.page.evaluate(PLACES), places, 'the note moves another part');
});
