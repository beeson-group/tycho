import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { startRelay } from '../scripts/relay.mjs';
import { converge, open, talk } from './helpers/client.mjs';
import { A, BACKDROP, DIR, QUERY, copySlide, openDeck, pasteSlides, pasted, status } from './helpers/cross-deck.mjs';
import { post, raw, until } from './helpers/session.mjs';

const SECRET = 'a secret of the relay of the tests';
const DATA = { families: [{ piece: 'arc', points: [[0, 0], [1, 1]] }] };
const WRITTEN = (data) => `Beeson.trajectories(${JSON.stringify(data)});`;
const media = (server) => (existsSync(join(server.talk, 'src/backdrops')) ? readdirSync(join(server.talk, 'src/backdrops')).sort() : []);
const dataOf = (path) => {
  const text = readFileSync(path, 'utf8').trim();
  return JSON.parse(text.slice(text.indexOf('(') + 1, text.lastIndexOf(')')));
};

test('the edit command takes a .js file only when it holds one call of Beeson.trajectories, and writes it again from its data', async (t) => {
  const server = await talk(t);
  const { port, base } = server.edit;
  mkdirSync(join(server.talk, 'src/backdrops'), { recursive: true });
  writeFileSync(join(server.talk, 'src/backdrops/tool.js'), 'window.tool = 1;\n');
  const { token } = (await post(port, `${base}.session/hello`, { name: 'Ann' })).json();
  const put = (name, body, headers = {}) => raw(port, 'PUT', `${base}.session/media/${name}?token=${token}`, { body, headers });
  const sha = (body) => createHash('sha256').update(body).digest('hex');

  const spaced = `\n  Beeson.trajectories (\n ${JSON.stringify(DATA, null, 2)}\n )  \n`;
  const taken = await put('path.js', spaced, { 'x-content-sha256': sha(spaced) });
  assert.equal(taken.status, 200, taken.text);
  assert.deepEqual(taken.json(), { path: 'src/backdrops/path.js' });
  assert.equal(readFileSync(join(server.talk, 'src/backdrops/path.js'), 'utf8'), WRITTEN(DATA));
  assert.deepEqual((await put('path.js', WRITTEN(DATA), { 'x-content-sha256': sha(WRITTEN(DATA)) })).json(), { path: 'src/backdrops/path.js' });

  for (const body of ['window.ran = 1;', `${WRITTEN(DATA)}\nwindow.ran = 1;`, 'Beeson.trajectories({"a": 1}', 'Beeson.trajectories(window.ran = 1);', `Beeson.trajectories(${JSON.stringify(DATA)}, 2);`, '']) {
    const refused = await put('bad.js', body);
    assert.equal(refused.status, 415, body);
    assert.match(refused.json().error, /one call of Beeson\.trajectories with JSON data/);
  }
  assert.ok(!media(server).includes('bad.js'));

  const onto = await put('tool.js', WRITTEN(DATA));
  assert.equal(onto.status, 200, onto.text);
  assert.notEqual(onto.json().path, 'src/backdrops/tool.js');
  assert.equal(readFileSync(join(server.talk, 'src/backdrops/tool.js'), 'utf8'), 'window.tool = 1;\n');
  assert.deepEqual(media(server), ['path.js', 'tool-2.js', 'tool.js']);
});

test('a guest pastes a slide with a backdrop, and its trajectory file is in the talk folder of the host, written again from its data', { timeout: 180_000 }, async (t) => {
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const server = await talk(t);
  cpSync(resolve(DIR, 'a'), join(server.talk, DIR, 'a'), { recursive: true });
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const shared = await post(server.edit.port, `${server.edit.base}.session/share`, { relay: relay.url, secret: SECRET });
  assert.equal(shared.status, 200, shared.text);
  const link = shared.json().link;
  const a = await openDeck(browser, `${new URL(A, link).href}?${QUERY}`, A);
  const text = await copySlide(a, BACKDROP);
  const guest = await open(browser, link, { name: 'Gus' });
  await a.close();
  await pasteSlides(guest, 'One', text);
  await pasted(guest, 60_000);
  assert.doesNotMatch((await status(guest)).message ?? '', /path\.js/);
  const after = await converge(server, [guest], 'the paste to reach index.html', 60_000);
  const [, path] = after.match(/data-trajectories="(src\/backdrops\/[^"]+\.js)"/) ?? [];
  assert.ok(path, after);
  await until(() => existsSync(join(server.talk, path)), `${path} to be in the talk folder`);
  assert.equal(readFileSync(join(server.talk, path), 'utf8'), WRITTEN(dataOf(resolve(DIR, 'a/data/path.js'))));
});
