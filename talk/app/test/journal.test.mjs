import assert from 'node:assert/strict';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { DeviceJournals } from '../../desktop/journal.ts';
import { openProject } from '../../src/edit/project.ts';
import { startDeviceServer } from '../server/device-server.ts';

const DECK = `<!doctype html>
<html><head><title>A talk</title></head>
<body>
<!--  bytes  that   stay -->
<div class="reveal"><div class="slides">
<section><h2>One</h2><p>First slide</p></section>
<section><h2>Two</h2><p>Second slide</p></section>
</div></div>
</body></html>
`;
const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const PROJECT = 'prj_talk';
const running = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(holds, what, ms = 10_000) {
  for (const end = performance.now() + ms; !holds(); await sleep(10)) assert.ok(performance.now() < end, `timed out waiting for ${what}`);
}

function folder(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-journal-')));
  t.after(async () => {
    for (const close of running.splice(0)) await close();
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function talkIn(dir) {
  mkdirSync(join(dir, 'talk'));
  writeFileSync(join(dir, 'talk', 'index.html'), DECK);
  return dir;
}

function start(dir) {
  const lines = [];
  const log = (line) => lines.push(line);
  const journals = new DeviceJournals(join(dir, 'journal'), log);
  const session = openProject({ root: join(dir, 'talk'), managed: true, journal: journals.of(PROJECT), log });
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await session.close();
    journals.close();
  };
  running.push(close);
  const index = join(dir, 'talk', 'index.html');
  const type = (after, letters, person = 'person_ann') => {
    for (const letter of letters) {
      const at = session.authority.text.indexOf(after) + after.length;
      assert.ok(session.authority.enter([{ start: at, end: at, text: letter }], person).answer.ok);
      after += letter;
    }
  };
  return { session, journals, lines, close, type, index, read: () => readFileSync(index, 'utf8') };
}

function killed(t, dir) {
  const copy = folder(t);
  cpSync(dir, copy, { recursive: true });
  return copy;
}

const bases = (dir) => readdirSync(join(dir, 'journal')).filter((name) => name.endsWith('.html'));

test('every confirmed change is in the talk after a kill, whether index.html has none, some, or all of the changes', async (t) => {
  const dir = talkIn(folder(t));
  const app = start(dir);
  app.type('First slide', ' typed');
  const some = app.session.authority.text;
  app.type('Second slide', ' as well', 'person_ben');
  const text = app.session.authority.text;
  assert.equal(app.read(), DECK, 'index.html is not written while text is typed');
  assert.equal(text, DECK.replace('First slide', 'First slide typed').replace('Second slide', 'Second slide as well'));
  const states = Object.entries({ none: DECK, some, all: text }).map(([what, onDisk]) => ({ what, onDisk, copy: killed(t, dir) }));
  for (const { what, onDisk, copy } of states) {
    writeFileSync(join(copy, 'talk', 'index.html'), onDisk);
    const again = start(copy);
    assert.equal(again.session.authority.text, text, `the text with ${what} of the changes in index.html`);
    assert.equal(again.session.authority.applied('person_ben'), ' as well'.length);
    await until(() => again.read() === text && !bases(copy).length, 'index.html to have every change, and the journal to be empty');
    await again.close();
    assert.equal(start(copy).session.authority.text, text);
  }
});

test('changes typed after a kill are kept through a second kill', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' one');
  const second = killed(t, dir);
  start(second).type('First slide one', ' two');
  assert.match(start(killed(t, second)).session.authority.text, /First slide one two</);
});

test('a file changed by another program after a kill is merged with the changes in the journal', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' typed');
  const copy = killed(t, dir);
  writeFileSync(join(copy, 'talk', 'index.html'), DECK.replace('<h2>Two</h2>', '<h2>Two, by git</h2>'));
  const again = start(copy);
  await until(() => /First slide typed</.test(again.read()) && /Two, by git</.test(again.read()), 'both changes in index.html');
  assert.equal(again.read(), DECK.replace('First slide', 'First slide typed').replace('<h2>Two</h2>', '<h2>Two, by git</h2>'));
});

test('a file that an agent saves from an earlier text while changes are only in the journal keeps both, also after a kill', async (t) => {
  const dir = talkIn(folder(t));
  const app = start(dir);
  app.type('First slide', ' one');
  await until(() => /First slide one</.test(app.read()), 'the first change in index.html');
  app.type('First slide one', ' two');
  writeFileSync(app.index, DECK.replace('<h2>Two</h2>', '<h2>Two, by the agent</h2>'));
  await until(() => /Two, by the agent</.test(app.session.authority.text), 'the change of the agent in the session');
  const copy = killed(t, dir);
  const both = DECK.replace('First slide', 'First slide one two').replace('<h2>Two</h2>', '<h2>Two, by the agent</h2>');
  assert.equal(app.session.authority.text, both);
  await until(() => app.read() === both, 'both changes in index.html');
  const again = start(copy);
  assert.equal(again.session.authority.text, both);
});

test('index.html is written about a second after the last change, not while text is typed, and at once when the app quits', async (t) => {
  const dir = talkIn(folder(t));
  const app = start(dir);
  let last = 0;
  for (let n = 0; n < 20; n++) {
    app.type('First slide', 'x');
    last = performance.now();
    await sleep(100);
    assert.equal(app.read(), DECK, 'index.html was written while text was typed');
  }
  await until(() => app.read() !== DECK, 'index.html to be written');
  const waited = performance.now() - last;
  assert.ok(waited < 2000, `index.html was written ${waited} ms after the last change`);
  assert.equal(app.read(), DECK.replace('First slide', `First slide${'x'.repeat(20)}`));
  app.type('Second slide', ' last');
  await app.close();
  assert.match(app.read(), /Second slide last</);
  assert.deepEqual(bases(dir), []);
});

test('the changes of the journal file of the edit command are taken, and are in the journal of the app with the next change', async (t) => {
  const dir = talkIn(folder(t));
  const command = openProject({ root: join(dir, 'talk'), managed: true, log: () => {} });
  running.push(() => command.close());
  const at = DECK.indexOf('First slide') + 'First slide'.length;
  command.authority.enter([{ start: at, end: at, text: ' typed' }], 'person_ann');
  const app = start(killed(t, dir));
  assert.match(app.session.authority.text, /First slide typed</);
  app.type('First slide typed', ' again');
  await app.close();
  assert.match(app.read(), /First slide typed again</);
  assert.ok(!readdirSync(join(app.index, '..', '.session')).includes('journal.jsonl'));
});

test('a journal that cannot be read is kept beside a new one, and a base that is in no journal is removed', (t) => {
  const dir = folder(t);
  mkdirSync(join(dir, 'journal'));
  writeFileSync(join(dir, 'journal', 'journal.sqlite'), 'not a database, and long enough to be read as the header of one'.repeat(20));
  const lines = [];
  new DeviceJournals(join(dir, 'journal'), (line) => lines.push(line)).close();
  assert.equal(lines.length, 1);
  assert.equal(readdirSync(dir).filter((name) => name.startsWith('journal-unreadable-')).length, 1);
  writeFileSync(join(dir, 'journal', '0123456789ab.html'), DECK);
  new DeviceJournals(join(dir, 'journal'), () => {}).close();
  assert.deepEqual(bases(dir), []);
});

test('changes that cannot be read from the journal are kept in it after index.html is written again', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' typed');
  const copy = killed(t, dir);
  const [base] = bases(copy);
  writeFileSync(join(copy, 'talk', 'index.html'), DECK.replace('<h2>Two</h2>', '<h2>Two, by git</h2>'));
  writeFileSync(join(copy, 'journal', base), 'damaged');
  const again = start(copy);
  assert.equal(again.lines.filter((line) => /could not read the journal/.test(line)).length, 1);
  again.type('First slide', ' again');
  await again.close();
  assert.match(again.read(), /First slide again</);
  assert.deepEqual(bases(copy), [base]);
  const journals = new DeviceJournals(join(copy, 'journal'), () => {});
  running.push(() => journals.close());
  assert.equal(journals.run('SELECT patches FROM steps').length, ' typed'.length);
  assert.deepEqual(bases(copy), [base]);
});

async function boot(t) {
  const dataDir = folder(t);
  const log = () => {};
  const journals = new DeviceJournals(join(dataDir, 'journal'), log);
  const { running: server, origin, key, session } = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Ann', journals, log });
  running.push(async () => {
    await server.close();
    journals.close();
  });
  const headers = {
    host: new URL(origin).host,
    origin,
    'x-tycho-app': key,
    'x-slides-app': '1',
    cookie: `slides_session=${session}`,
    'content-type': 'application/json',
  };
  const send = (method, path, body) =>
    new Promise((done, fail) => {
      const req = request({ host: '127.0.0.1', port: server.port, path, method, headers }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (part) => (text += part));
        res.on('end', () => done({ status: res.statusCode, text }));
      });
      req.on('error', fail);
      req.end(body && JSON.stringify(body));
    });
  const { project } = JSON.parse((await send('POST', '/api/projects', { title: 'Journal' })).text);
  const talk = join(dataDir, 'talks', 'talk-journal');
  const open = await server.pool.get(project.id, project.slug, project.themeVersion);
  const caller = { userId: 'ann', name: 'Ann', role: 'owner' };
  const post = async (route, body) => {
    const bytes = Buffer.from(JSON.stringify(body));
    const answer = await open.handle(
      { method: 'POST', path: `/p/${project.id}/${route}`, query: '', headers: { 'content-type': 'application/json' }, body: bytes, direct: false },
      route,
      caller,
    );
    assert.equal(answer.status, 200);
    return JSON.parse(answer.body);
  };
  const { token, client, v, text } = await post('.session/hello', { name: '' });
  const start = text.indexOf('</title>');
  const type = async (letters) =>
    assert.equal((await post('.session/op', { token, client, seq: 1, base: v, patches: [{ start, end: start, text: letters }] })).ok, true);
  return { dataDir, send, id: project.id, talk, type, read: () => readFileSync(join(talk, 'index.html'), 'utf8') };
}

test('the journal is in the data of the app and not in the folder of the talk, and is removed with the talk', async (t) => {
  const { dataDir, send, id, talk, type } = await boot(t);
  await type(' typed');
  assert.equal(bases(dataDir).length, 1);
  assert.deepEqual(
    readdirSync(talk, { recursive: true }).filter((name) => /journal|sqlite/.test(name)),
    [],
  );
  assert.ok((await send('DELETE', `/api/projects/${id}`)).status < 300);
  assert.deepEqual(bases(dataDir), []);
});

test(
  'a change is confirmed only once it is in index.html when the journal cannot be written',
  { skip: process.getuid?.() === 0 && 'root writes into every folder' },
  async (t) => {
    const { dataDir, type, read } = await boot(t);
    chmodSync(join(dataDir, 'journal'), 0o500);
    try {
      await type(' typed');
      assert.match(read(), / typed<\/title>/);
    } finally {
      chmodSync(join(dataDir, 'journal'), 0o700);
    }
  },
);
