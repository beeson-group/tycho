import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Authority, Replica, diff, openProject } from '../theme/edit.mjs';
import { Files, Shared, toFull, toShort } from '../src/edit/embedded.ts';

const NAME = /<script type="application\/octet-stream" data-tycho-file="(scene|data):([0-9a-f]{64})"><\/script>/g;
const script = (kind, bytes) => `<script type="application/octet-stream" data-tycho="${kind}" data-encoding="base64">${bytes.toString('base64')}</script>`;
const viewer = (scene, data) => `<tycho-viewer kiosk>\n${script('scene', scene)}\n${script('data', data)}\n</tycho-viewer>`;
const viewers = Array.from({ length: 4 }, () => viewer(randomBytes(300), randomBytes(40_000)));
const slide = (n, body = '') => `<section>\n  <h2>Slide ${n}</h2>\n  <p>Words of slide ${n}.</p>\n${body}</section>\n`;
const DECK = `<!doctype html>\n<html>\n<head></head>\n<body>\n<div class="reveal"><div class="slides">\n${slide(1)}${slide(2, viewers[0])}${slide(3, viewers[1])}${slide(4)}</div></div>\n</body>\n</html>\n`;

function setup(text = DECK) {
  const files = new Files();
  const full = new Authority(text);
  const shared = new Shared(full, files, files.short(text));
  return { files, full, shared };
}

const agrees = ({ files, full, shared }) => {
  assert.equal(shared.authority.version, full.version);
  assert.equal(files.full(shared.authority.text), full.text);
};

test('the embedded files are named in the short text, and the full text has the same bytes', () => {
  const { files, full, shared } = setup();
  assert.equal([...shared.authority.text.matchAll(NAME)].length, 4);
  assert.ok(shared.authority.text.length < 2000);
  agrees({ files, full, shared });
  const [, , hash] = [...shared.authority.text.matchAll(NAME)][1];
  assert.equal(createHash('sha256').update(files.bytes(hash)).digest('hex'), hash);
  const small = DECK.replaceAll(viewers[0], viewer(randomBytes(30), randomBytes(300))).replaceAll(viewers[1], '');
  assert.equal(new Files().short(small), small);
  const odd = DECK.replaceAll('=</script>', '= </script>').replace(/(data-tycho="data" data-encoding="base64">)/g, '$1\n');
  assert.equal(new Files().short(odd), odd);
});

test('a place of the short text and its place in the full text are found from each other', () => {
  const { files, full, shared } = setup();
  const regions = files.regions(shared.authority.text);
  for (const word of ['Slide 1', 'Slide 2', 'Slide 3', 'Slide 4', '</html>']) {
    const at = shared.authority.text.indexOf(word);
    assert.equal(toFull(regions, at), full.text.indexOf(word));
    assert.equal(toShort(regions, full.text.indexOf(word)), at);
  }
});

test('people and a file change a deck at random, and the short text of every page stays the full text of the server', () => {
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const own = setup();
  const { full, shared } = own;
  const pages = [0, 1].map((i) => new Replica(`page-${i}`, shared.authority.text, shared.authority.version));
  const moved = (text) => {
    const parts = text.split(/(?=<section>)|(?=<\/div><\/div>)/);
    const last = parts.length - 1;
    if (last < 3) return DECK;
    const [a, b] = [1 + next(last - 1), 1 + next(last - 1)];
    const kind = next(6);
    if (kind === 0) [parts[a], parts[b]] = [parts[b], parts[a]];
    else if (kind === 1 && last > 3) parts.splice(a, 1);
    else if (kind === 2 && last < 9) parts.splice(a, 0, parts[b]);
    else if (kind === 3) parts[a] = parts[a].replace('Words', `More words ${next(100)}`);
    else if (kind === 4) parts[a] = parts[a].replace(/<h2>[^<]*/, `<h2>Title ${next(100)}`);
    else parts[a] = parts[a].replace('<tycho-viewer kiosk>', `<tycho-viewer kiosk class="c${next(9)}">`);
    return parts.join('');
  };
  const send = (page) => {
    const request = page.outgoing();
    if (request) page.answer(request, shared.submit(request, 'person'));
  };
  const read = (page) => {
    const ops = shared.authority.since(page.version);
    if (ops) page.receiveAll(ops);
    if (!ops || page.needsResync) page.resync(shared.authority.text, shared.authority.version);
  };
  for (let round = 0; round < 1000; round++) {
    const who = next(5);
    if (who < 4) {
      const page = pages[who % 2];
      if (next(3)) page.edit(moved(page.mine));
      send(page);
      if (next(2)) read(page);
    } else {
      let text = moved(full.text);
      if (!next(4)) text = text.replace(viewers[next(4)], () => viewers[next(4)]);
      if (!next(8)) text = text.replace(/(data-tycho="data" data-encoding="base64">.{400})..../, `$1AbC${next(10)}`);
      full.enter(diff(full.text, text), 'file');
    }
    agrees(own);
  }
  for (let i = 0; i < 20; i++) for (const page of pages) (read(page), send(page), read(page));
  for (const page of pages) assert.equal(page.mine, shared.authority.text);
  assert.ok(full.n > 300, `${full.n} operations`);
});

test('a file that is not known to the deck is refused, and a literal name in the deck keeps the full text', () => {
  const own = setup();
  const { full, shared } = own;
  const unknown = `<script type="application/octet-stream" data-tycho-file="data:${'0'.repeat(64)}"></script>`;
  const request = { client: 'page', seq: 1, base: shared.authority.version, patches: [{ start: 0, end: 0, text: unknown }] };
  assert.equal(shared.submit(request, 'person').reason, 'invalid');
  assert.equal(full.text, DECK);
  const [known] = shared.authority.text.match(NAME);
  full.enter([{ start: 0, end: 0, text: known }], 'file');
  assert.equal(shared.authority.text, full.text);
  assert.equal(shared.authority.since(`${full.epoch}.0`), null);
  const typed = { client: 'page', seq: 2, base: shared.authority.version, patches: [{ start: 1, end: 1, text: 'x' }] };
  assert.equal(shared.submit(typed, 'person').ok, true);
  assert.equal(shared.authority.text, full.text);
});

const req = (method, path, { query = '', body } = {}) => ({ method, path, query, headers: body ? { 'content-type': 'application/json' } : { 'sec-fetch-mode': 'navigate' }, body: Buffer.from(body ? JSON.stringify(body) : ''), direct: true });

test('a page of the web app gets the short text, and the disk, the history, and the comments keep the full text', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'slides-embedded-'));
  const [root, theme, brand] = ['talk', 'theme', 'brand'].map((name) => join(base, name));
  for (const dir of [root, theme, brand]) mkdirSync(dir);
  writeFileSync(join(root, 'index.html'), DECK);
  writeFileSync(join(theme, 'beeson.js'), readFileSync('theme/beeson.js'));
  const owner = { userId: 'one', name: 'One', role: 'owner', direct: true };
  const show = { userId: 'show:x', name: 'Show', role: 'show', direct: true };
  const start = () => openProject({ root, managed: true, overlays: { theme, brand }, log: () => {} });
  let project = start();
  t.after(async () => {
    await project.close();
    rmSync(base, { recursive: true, force: true, maxRetries: 5 });
  });
  const get = (path, query, caller = owner) => project.handle(req('GET', path, { query }), path, caller);
  const post = async (path, body) => JSON.parse((await project.handle(req('POST', path, { body }), path, owner)).body);

  const page = (await get('index.html', 'edit&session')).body.toString();
  assert.ok(page.length < 12_000, `the page has ${page.length} characters`);
  const boot = JSON.parse(/id="beeson-session-boot">([^<]*)</.exec(page)[1]);
  const names = [...boot.text.matchAll(NAME)];
  assert.equal(names.length, 4);
  const file = await get(`@file/${names[1][2]}`, '', show);
  assert.equal(file.status, 200);
  assert.match(file.headers['Cache-Control'], /immutable/);
  assert.equal(file.body.toString('base64'), /data-tycho="data"[^>]*>([^<]*)</.exec(DECK)[1]);
  assert.equal((await get(`@file/${'0'.repeat(64)}`, '')).status, 404);
  assert.ok((await get('index.html', '', show)).body.length < 6000);
  assert.ok((await get('index.html', 'print-pdf')).body.length > 100_000);
  assert.ok((await get('index.html', 'edit')).body.toString().includes(viewers[0]));
  const read = await project.handle({ ...req('GET', 'index.html'), headers: { 'sec-fetch-mode': 'cors' } }, 'index.html', owner);
  assert.equal(read.body.toString(), DECK, 'the editor without a session reads the whole deck');

  const { token } = boot.hello;
  const at = boot.text.indexOf('<h2>Slide 4');
  const added = await post('.session/comments', { token, base: boot.v, text: 'Shorter?', anchor: { start: at, end: at + 4 }, slide: { start: boot.text.lastIndexOf('<section>', at), end: boot.text.lastIndexOf('<section>', at) + 9 } });
  assert.equal(added.anchor.start, at);
  const gone = boot.text.replace(/<section>\n {2}<h2>Slide 2[\s\S]*?<\/section>\n/, '').replace('Words of slide 4', 'The words of slide 4');
  assert.equal((await post('.session/op', { token, seq: 1, base: boot.v, patches: diff(boot.text, gone) })).ok, true);
  const listed = JSON.parse((await get('.session/comments', `token=${token}`)).body).comments[0];
  assert.equal(listed.anchor.start, gone.indexOf('<h2>Slide 4'));
  await project.disk.flush();
  const saved = DECK.replace(slide(2, viewers[0]), '').replace('Words of slide 4', 'The words of slide 4');
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), saved);
  await project.close();
  const history = readFileSync(join(root, '.session', 'history.jsonl'), 'utf8');
  assert.ok(!history.includes('data-tycho-file'));

  project = start();
  const again = JSON.parse(/id="beeson-session-boot">([^<]*)</.exec((await get('index.html', 'edit&session')).body.toString())[1]);
  assert.equal(again.text, gone);
  const { versions } = JSON.parse((await get('.session/history', `token=${again.hello.token}`)).body);
  const detail = JSON.parse((await get(`.session/history/${versions[0].id}`, `token=${again.hello.token}`)).body);
  assert.ok(detail.marks.some((m) => gone.slice(m.start, m.end).includes('T')), JSON.stringify(detail.marks));
  const undone = await post('.session/op', { token: again.hello.token, seq: 1, base: again.v, patches: diff(again.text, boot.text) });
  assert.equal(undone.ok, true, 'a slide that was deleted before the restart comes back from the history');
  await project.disk.flush();
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), DECK);
});

test('a comment at a place of a short text that the server no longer has is refused, and is not stored at another place', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'slides-embedded-base-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  writeFileSync(join(base, 'index.html'), DECK);
  const project = openProject({ root: base, managed: true, overlays: { theme: resolve('theme'), brand: resolve('brand') }, log: () => {} });
  t.after(() => project.close());
  const owner = { userId: 'one', name: 'One', role: 'owner', direct: true };
  const page = (await project.handle(req('GET', 'index.html', { query: 'edit&session' }), 'index.html', owner)).body.toString();
  const boot = JSON.parse(/id="beeson-session-boot">([^<]*)</.exec(page)[1]);
  const [known] = boot.text.match(NAME);
  project.authority.enter([{ start: 0, end: 0, text: known }], 'file');
  const at = boot.text.indexOf('<h2>Slide 4');
  const body = { token: boot.hello.token, base: boot.v, text: 'Shorter?', anchor: { start: at, end: at + 4 }, slide: { start: at - 12, end: at - 3 } };
  const answer = await project.handle(req('POST', '.session/comments', { body }), '.session/comments', owner);
  assert.equal(answer.status, 409);
});
