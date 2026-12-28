import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import fs, { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import { createServer, request as httpRequest } from 'node:http';
import { connect, createServer as createNetServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { startRelay } from '../scripts/relay.mjs';
import { start } from '../theme/edit.mjs';
import { DECK, EDIT, guestKey, post, raw, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const text = (file) => readFileSync(file, 'utf8');

test('the edit command serves a session and writes every edit into index.html', { timeout: 300_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(talk, 'figures'));
  writeFileSync(join(talk, 'figures', 'plot.png'), 'png');
  writeFileSync(join(talk, '.env'), 'SECRET=1');
  mkdirSync(join(talk, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(talk, 'node_modules', 'x', 'index.js'), 'x');
  mkdirSync(join(root, 'outside'));
  writeFileSync(join(root, 'outside', 'secret.txt'), 'secret');
  if (process.platform !== 'win32') symlinkSync(join(root, 'outside'), join(talk, 'outside'));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const { port, base } = edit;
  const file = join(talk, 'index.html');
  const api = (route) => `${base}.session/${route}`;

  const hello = (await post(port, api('hello'), { name: 'Ann' })).json();
  assert.equal(hello.host, true);
  assert.equal(hello.color, 0);
  assert.equal(hello.text, DECK);
  assert.match(hello.v, /^[A-Za-z0-9_-]+\.0$/);
  const epoch = hello.v.split('.')[0];
  assert.deepEqual(hello.people.map((p) => p.name), ['Ann']);
  const bo = (await post(port, api('hello'), { name: 'Bo' })).json();
  assert.equal(bo.color, 1);
  const ann = { name: 'Ann', person: hello.person, client: hello.client };
  const boAgain = { name: 'Bo', person: bo.person, client: bo.client };

  await t.test('an operation is applied and given to a poll of events', async () => {
    const at = DECK.indexOf('One');
    const answer = (await post(port, api('op'), { token: hello.token, seq: 1, base: hello.v, patches: [{ start: at, end: at + 3, text: 'Uno' }] })).json();
    assert.deepEqual(answer, { ok: true, v: `${epoch}.1` });
    const events = (await raw(port, 'GET', `${api('events')}?token=${hello.token}&since=${hello.v}`)).json();
    assert.equal(events.ops.length, 1);
    assert.equal(events.ops[0].author, hello.person);
    assert.deepEqual(events.people.map((p) => p.name).sort(), ['Ann', 'Bo']);
  });

  await t.test('a long poll is answered when an operation of another person arrives', async () => {
    const waiting = raw(port, 'GET', `${api('events')}?token=${hello.token}&since=${epoch}.1`);
    const at = DECK.indexOf('Two');
    const answer = (await post(port, api('op'), { token: bo.token, seq: 1, base: `${epoch}.1`, patches: [{ start: at, end: at + 3, text: 'Deux' }] })).json();
    assert.equal(answer.ok, true);
    const events = (await waiting).json();
    assert.deepEqual(events.ops.map((op) => op.author), [bo.person]);
    assert.equal(events.v, `${epoch}.2`);
  });

  await t.test('an operation that conflicts with an earlier one of its base is refused whole', async () => {
    const at = DECK.indexOf('First');
    const first = (await post(port, api('op'), { token: hello.token, seq: 2, base: `${epoch}.2`, patches: [{ start: at, end: at + 5, text: 'Primo' }] })).json();
    assert.equal(first.ok, true);
    const request = { token: bo.token, seq: 2, base: `${epoch}.2`, patches: [{ start: 0, end: 0, text: '<!-- a -->' }, { start: at + 1, end: at + 2, text: 'X' }] };
    const second = (await post(port, api('op'), request)).json();
    assert.deepEqual(second, { ok: false, reason: 'conflict', v: `${epoch}.3` });
    const repeated = (await post(port, api('op'), request)).json();
    assert.deepEqual(repeated, second);
    assert.equal((await post(port, api('op'), { token: 'n'.repeat(22), seq: 1, base: `${epoch}.3`, patches: [] })).json().reason, 'unknown');
  });

  const current = async () => (await raw(port, 'GET', `${base}index.html`)).text;

  await t.test('index.html is written atomically with the text of the authority', async () => {
    const expected = await current();
    assert.ok(expected.includes('Uno') && expected.includes('Deux') && expected.includes('Primo') && !expected.includes('<!-- a -->'));
    await until(() => text(file) === expected, 'the file to hold the text of the authority');
    assert.deepEqual(readdirSync(talk).filter((n) => n.endsWith('.tmp')), []);
  });

  await t.test('the file is written at the latest 1 s after the first unwritten operation while edits go on', async () => {
    const hi = (await post(port, api('hello'), { name: 'Cy' })).json();
    let v = hi.v;
    let seq = 0;
    let writtenAt = null;
    for (let tries = 0; tries < 3 && (writtenAt === null || writtenAt >= 2500); tries++) {
      await until(async () => text(file) === (await current()), 'the earlier operations to be written');
      const first = seq + 1;
      const started = Date.now();
      writtenAt = null;
      const at = (await current()).indexOf('</body>');
      while (Date.now() - started < 3000) {
        const answer = (await post(port, api('op'), { token: hi.token, seq: ++seq, base: v, patches: [{ start: at, end: at, text: `<i>${seq}</i>` }] })).json();
        assert.equal(answer.ok, true);
        v = answer.v;
        if (writtenAt === null && text(file).includes(`<i>${first}</i>`)) writtenAt = Date.now() - started;
        await new Promise((done) => setTimeout(done, 100));
      }
    }
    assert.ok(writtenAt !== null && writtenAt < 2500, `the file was written ${writtenAt} ms after the first operation`);
    await until(async () => text(file) === (await current()), 'the last operations to be written');
  });

  await t.test('a change of the file by another program reaches a poll as an operation of the author file', async () => {
    const v = (await post(port, api('hello'), ann)).json().v;
    await until(async () => text(file) === (await current()), 'the file to be written');
    writeFileSync(file, text(file).replace('</body>', '<section>\n  <h2>Three</h2>\n</section>\n</body>'));
    const ops = await until(async () => {
      const events = (await raw(port, 'GET', `${api('events')}?token=${hello.token}&since=${v}`)).json();
      return events.ops.some((op) => op.author === 'file') && events.ops;
    }, 'an operation of the file');
    assert.ok(ops.find((op) => op.author === 'file').patches.some((p) => p.text.includes('Three')));
    assert.ok((await current()).includes('<h2>Three</h2>'));
  });

  await t.test('a change of a line by another program after an operation in this line keeps the operation once', async () => {
    await until(async () => text(file) === (await current()), 'the file to be written');
    const dee = (await post(port, api('hello'), { name: 'Dee' })).json();
    const at = dee.text.indexOf('Second slide</p>') + 'Second slide'.length;
    assert.equal((await post(port, api('op'), { token: dee.token, seq: 1, base: dee.v, patches: [{ start: at, end: at, text: 'nih' }] })).json().ok, true);
    await until(() => text(file).includes('<p>Second slidenih</p>'), 'the operation to be written');
    const head = await current();
    writeFileSync(file, head.replace('<p>Second slidenih</p>', '<p>2nd slidenih, see X</p>'));
    await until(async () => (await current()) !== head && text(file) === (await current()), 'the change of the file to be merged');
    assert.equal(text(file).split('\n').find((line) => line.includes('2nd')), '  <p>2nd slidenih, see X</p>');
    const again = (await post(port, api('hello'), { name: 'Dee', person: dee.person, client: dee.client })).json();
    const from = again.text.indexOf('<p>2nd slidenih, see X</p>');
    const back = { start: from, end: from + '<p>2nd slidenih, see X</p>'.length, text: '<p>Second slide</p>' };
    assert.equal((await post(port, api('op'), { token: dee.token, seq: 2, base: again.v, patches: [back] })).json().ok, true);
    await until(async () => text(file).includes('<p>Second slide</p>') && text(file) === (await current()), 'the line to be set back');
  });

  await t.test('an agent that writes a file read before an operation keeps the operation', async () => {
    await until(async () => text(file) === (await current()), 'the file to be written');
    const read = text(file);
    const v = (await post(port, api('hello'), boAgain)).json().v;
    const at = (await current()).indexOf('Second slide');
    const answer = (await post(port, api('op'), { token: bo.token, seq: 10, base: v, patches: [{ start: at, end: at + 6, text: 'Seconda' }] })).json();
    assert.equal(answer.ok, true);
    await until(() => text(file).includes('Seconda slide'), 'the operation to be written');
    writeFileSync(file, read.replace('<h2>Uno</h2>', '<h2>Uno, by the agent</h2>'));
    await until(async () => {
      const now = await current();
      return now.includes('Uno, by the agent') && now.includes('Seconda slide') && text(file) === now;
    }, 'the edit of the agent and the operation to be in the file');
  });

  await t.test('a page and the text that the editor reads are of one version', async () => {
    const v = (await post(port, api('hello'), ann)).json().v;
    const n = Number(v.split('.')[1]);
    const nav = await raw(port, 'GET', `${base}index.html?edit&session`, { headers: { 'sec-fetch-mode': 'navigate' } });
    assert.equal(nav.status, 302);
    assert.equal(nav.headers.location, `index.html?edit&session&v=${encodeURIComponent(v)}`);
    const old = await raw(port, 'GET', `${base}index.html?edit&session&v=${epoch}.0`, { headers: { accept: 'text/html' } });
    assert.equal(old.status, 302, 'a navigation to an older version is sent to the current one');
    const fetched = await raw(port, 'GET', `${base}index.html?edit&session&v=${epoch}.0`, { headers: { 'sec-fetch-mode': 'cors' } });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.text, DECK);
    assert.equal(fetched.headers['x-session-version'], `${epoch}.0`);
    assert.equal(fetched.headers['cache-control'], 'no-store, no-transform');
    assert.equal((await raw(port, 'GET', `${base}index.html?edit&session&v=other.0`, { headers: { 'sec-fetch-mode': 'cors' } })).status, 409);
    const back = (await post(port, api('hello'), { ...ann, v: `${epoch}.0` })).json();
    assert.equal(back.text, undefined);
    assert.equal(back.ops.length, n);
    assert.equal((await post(port, api('hello'), { ...ann, v: `other.0` })).json().text, await current());
  });

  await t.test('a proxy is told to keep every byte of the page and of the files of the talk, e.g. the email obfuscation of Cloudflare', async () => {
    for (const path of ['index.html', 'index.html?edit', 'figures/plot.png']) {
      const served = await raw(port, 'GET', `${base}${path}`);
      assert.equal(served.status, 200, path);
      assert.match(served.headers['cache-control'], /(^|, )no-transform(,|$)/, path);
    }
  });

  await t.test('a media upload is given a clean name, a free name, and a capped size', async () => {
    const { token, v } = (await post(port, api('hello'), ann)).json();
    await raw(port, 'GET', `${api('events')}?token=${token}&since=${v}`);
    const put = (name, body, headers) => raw(port, 'PUT', api(`media/${name}?token=${token}`), { body, headers });
    assert.deepEqual((await put('My%20Plot%20(1).PNG', 'a')).json(), { path: 'figures/my-plot-1.png' });
    assert.deepEqual((await put('My%20Plot%20(1).PNG', 'b')).json(), { path: 'figures/my-plot-1-2.png' });
    assert.deepEqual((await put('plot.png', 'c')).json(), { path: 'figures/plot-2.png' });
    assert.deepEqual((await put('..%2F..%2Fescape.png', 'd')).json(), { path: 'figures/escape.png' });
    assert.equal(text(join(talk, 'figures', 'my-plot-1-2.png')), 'b');
    assert.deepEqual((await put('Plot.PDF', '%PDF-1.4')).json(), { path: 'figures/plot.pdf' });
    assert.deepEqual((await put('Clip.MP4', 'v')).json(), { path: 'videos/clip.mp4' });
    assert.deepEqual((await put('videos%2Fclip.png', 'p')).json(), { path: 'videos/clip.png' });
    assert.deepEqual((await put('figures%2Fother.mp4', 'v')).json(), { path: 'videos/other.mp4' });
    assert.deepEqual((await put('src%2Fbackdrops%2Fescape.png', 'e')).json(), { path: 'figures/escape-2.png' });
    assert.deepEqual((await put('Decay.csv', 't,x\n0,1\n')).json(), { path: 'data/decay.csv' });
    assert.deepEqual((await put('arcs.js', 'Beeson.trajectories([[[0, 0], [1, 1]]]);')).json(), { path: 'src/backdrops/arcs.js' });
    assert.equal((await put('notes.txt', 'g')).status, 415);
    assert.equal((await put('run.exe', 'e')).status, 415);
    assert.equal((await put('index.html', 'f')).status, 415);
    const status = await new Promise((done, fail) => {
      const req = httpRequest({ host: '127.0.0.1', port, method: 'PUT', path: api(`media/big.mp4?token=${token}`), headers: { 'content-length': 64 * 1024 * 1024 + 1 } }, (res) => {
        res.resume();
        done(res.statusCode);
        req.destroy();
      });
      req.on('error', (e) => (e.code === 'ECONNRESET' || e.code === 'EPIPE' ? null : fail(e)));
      req.flushHeaders();
    });
    assert.equal(status, 413);
    assert.equal(readdirSync(join(talk, 'videos')).includes('big.mp4'), false);
  });

  await t.test('a request without the key, from another host, or out of the folder is refused', async () => {
    assert.equal((await raw(port, 'GET', '/index.html')).status, 404);
    assert.equal((await raw(port, 'GET', '/AAAAAAAAAAAAAAAAAAAAAA/index.html')).status, 404);
    assert.equal((await raw(port, 'GET', `${base}index.html`, { host: `evil.example:${port}` })).status, 403);
    assert.equal((await raw(port, 'GET', `${base}index.html`, { host: `localhost:${port}` })).status, 200);
    assert.equal((await raw(port, 'GET', `${base}figures/plot.png`)).text, 'png');
    for (const path of ['../index.html', 'media/../../outside/secret.txt', '%2e%2e/%2e%2e/outside/secret.txt', '%2E%2E%2Foutside%2Fsecret.txt', 'media%2F..%2F..%2Foutside', '%E0%A4%A', '.env', '.session/key', 'node_modules/x/index.js', 'figures/plot.png%00.txt']) {
      assert.equal((await raw(port, 'GET', `${base}${path}`)).status, 404, path);
    }
    if (process.platform !== 'win32') assert.equal((await raw(port, 'GET', `${base}outside/secret.txt`)).status, 404, 'a symlink that leaves the folder');
    assert.equal((await raw(port, 'POST', api('hello'), { body: '{"name":"x"}', headers: { 'content-type': 'text/plain' } })).status, 415);
    const page = await raw(port, 'GET', `${base}index.html`, { headers: { origin: 'http://evil.example' } });
    assert.equal(page.headers['access-control-allow-origin'], undefined);
  });

  await t.test('a range of a file is answered, and an unchanged file gets 304', async () => {
    writeFileSync(join(talk, 'videos', 'clip.mp4'), Buffer.from('0123456789'));
    const part = await raw(port, 'GET', `${base}videos/clip.mp4`, { headers: { range: 'bytes=2-5' } });
    assert.equal(part.status, 206);
    assert.equal(part.text, '2345');
    assert.equal(part.headers['content-range'], 'bytes 2-5/10');
    assert.equal(part.headers['content-type'], 'video/mp4');
    const etag = part.headers.etag;
    assert.equal((await raw(port, 'GET', `${base}videos/clip.mp4`, { headers: { 'if-none-match': etag } })).status, 304);
    assert.equal((await raw(port, 'GET', `${base}videos/clip.mp4`, { headers: { range: 'bytes=20-' } })).status, 416);
  });

  await t.test('share is refused for a request through the relay', async () => {
    const secret = 'a secret of the group, long enough';
    const relay = await startRelay({ host: '127.0.0.1', secret });
    t.after(() => relay.close());
    assert.equal((await raw(port, 'GET', api('share'))).json().link, null);
    const shared = (await post(port, api('share'), { relay: relay.url, secret })).json();
    const link = `${relay.url}/${await guestKey(edit)}/`;
    assert.equal(shared.link, `${link}index.html?edit&session`);
    const saved = JSON.parse(readFileSync(join(config, 'tycho-talk', 'relay.json'), 'utf8'));
    assert.deepEqual(saved, { relay: relay.url, secret });
    const through = await fetch(`${link}.session/share`);
    assert.equal(through.status, 403);
    const guest = await (await fetch(`${link}.session/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"Guest"}' })).json();
    assert.equal(guest.host, false);
    assert.deepEqual((await raw(port, 'DELETE', api('share'))).json(), { link: null });
    assert.equal((await fetch(`${link}index.html`)).status, 502);
  });

  if (process.platform !== 'win32') {
    await t.test('a stop answers the waiting polls with ended and writes the last operation', async () => {
      const v = (await post(port, api('hello'), ann)).json().v;
      const waiting = raw(port, 'GET', `${api('events')}?token=${hello.token}&since=${v}`);
      await until(async () => text(file) === (await current()), 'the file to be written');
      const answer = (await post(port, api('op'), { token: hello.token, seq: 50, base: v, patches: [{ start: 0, end: 0, text: '<!-- last -->\n' }] })).json();
      assert.equal(answer.ok, true);
      let events = (await waiting).json();
      const again = events.ended ? null : raw(port, 'GET', `${api('events')}?token=${hello.token}&since=${events.v}`);
      edit.child.kill('SIGTERM');
      if (again) events = (await again).json();
      assert.deepEqual(events.ended, { by: 'Ann' });
      assert.equal(await edit.exited, 0);
      assert.ok(text(file).startsWith('<!-- last -->\n'));
    });
  }
});

test('a byte-order mark is kept in the file and left out of the text', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(DECK)]));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const hello = (await post(edit.port, `${edit.base}.session/hello`, { name: 'Ann' })).json();
  assert.equal(hello.text, DECK);
  const answer = (await post(edit.port, `${edit.base}.session/op`, { token: hello.token, seq: 1, base: hello.v, patches: [{ start: 0, end: 15, text: '<!DOCTYPE html>' }] })).json();
  assert.equal(answer.ok, true);
  const file = join(talk, 'index.html');
  await until(() => readFileSync(file).subarray(3).toString('utf8').startsWith('<!DOCTYPE html>'), 'the file to be written');
  const bytes = readFileSync(file);
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.equal(bytes.subarray(3).toString('utf8'), DECK.replace('<!doctype html>', '<!DOCTYPE html>'));
});

test('the edit command refuses to start on an index.html that is not valid UTF-8', { timeout: 60_000 }, async (t) => {
  const { root, talk } = talkFolder(t, Buffer.concat([Buffer.from('<p>caf'), Buffer.from([0xe9]), Buffer.from('</p>\n')]));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const failed = await startEdit(talk).then(
    () => null,
    (e) => e,
  );
  assert.ok(failed, 'the edit command started');
  assert.match(failed.message, /exited with 1: index\.html is not valid UTF-8/);
});

test('a person keeps an id, a name, and a tone, kept in .session/people.json', { timeout: 120_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: config, APPDATA: config };
  let edit = await startEdit(talk, { env });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = async (body) => {
    const answer = await post(edit.port, api('hello'), body);
    assert.equal(answer.status, 200, answer.text);
    return answer.json();
  };
  const poll = (who, since) => raw(edit.port, 'GET', `${api('events')}?token=${who.token}&since=${since}`).then((r) => r.json());

  const ann = await hello({ name: '  Ann  ', person: 'short' });
  assert.match(ann.person, /^[A-Za-z0-9_-]{22,}$/, 'a malformed person id is replaced');
  assert.equal(ann.name, 'Ann');
  assert.equal(ann.color, 0);
  assert.deepEqual(ann.known, [{ person: ann.person, name: 'Ann', color: 0 }]);

  await t.test('a name taken by another person is refused, unless it is claimed', async () => {
    const other = 'B'.repeat(22);
    assert.deepEqual(await hello({ name: ' aNN ', person: other }), { taken: { name: 'Ann' } });
    assert.deepEqual(await hello({ name: 'ann', person: other, token: ann.token }), { taken: { name: 'Ann' } });
    const second = await hello({ name: 'ANN', person: other, claim: true });
    assert.equal(second.person, ann.person);
    assert.equal(second.name, 'Ann');
    assert.equal(second.color, 0);
    assert.notEqual(second.client, ann.client);
    assert.deepEqual(second.people.map((p) => [p.person, p.name]), [[ann.person, 'Ann'], [ann.person, 'Ann']], 'one person with two pages is listed twice');
    assert.deepEqual(second.known.map((p) => p.person), [ann.person]);
    await post(edit.port, api('bye'), { token: second.token });
  });

  await t.test('a new person gets the tone that the fewest people present have, and keeps it', async () => {
    const bo = await hello({ name: 'Bo' });
    const cy = await hello({ name: 'Cy' });
    const di = await hello({ name: 'Di' });
    assert.deepEqual([bo.color, cy.color, di.color], [1, 2, 3]);
    assert.equal((await hello({ name: 'Eve' })).color, 0);
    await post(edit.port, api('bye'), { token: bo.token });
    assert.equal((await hello({ name: 'Flo' })).color, 1);
    await post(edit.port, api('bye'), { token: di.token });
    assert.equal((await hello({ name: 'Bo', person: bo.person })).color, 1);
    assert.equal((await hello({ name: 'Gus' })).color, 3);
  });

  await t.test('a name is collapsed and cut to 40 characters', async () => {
    const long = await hello({ name: `  Maria   del\tCarmen ${'x'.repeat(60)}` });
    assert.equal(long.name, `Maria del Carmen ${'x'.repeat(23)}`);
    assert.equal(long.name.length, 40);
    assert.equal((await post(edit.port, api('hello'), { name: '   ' })).status, 400);
  });

  await t.test('a rename reaches every page through people and known, and an operation names its person', async () => {
    const again = await hello({ name: 'Ann', person: ann.person, token: ann.token });
    const bo = await hello({ name: 'Bo', person: again.known.find((p) => p.name === 'Bo').person });
    const first = await poll(ann, ann.v);
    const waiting = poll(ann, first.v);
    assert.deepEqual((await post(edit.port, api('name'), { token: bo.token, name: ' ANN ' })).json(), { taken: { name: 'Ann' } });
    assert.deepEqual((await post(edit.port, api('name'), { token: bo.token, name: 'Bob  Marsh' })).json(), { name: 'Bob Marsh' });
    const events = await waiting;
    assert.ok(events.people.some((p) => p.person === bo.person && p.name === 'Bob Marsh'));
    assert.ok(events.known.some((p) => p.person === bo.person && p.name === 'Bob Marsh'));
    const at = DECK.indexOf('One');
    const op = (await post(edit.port, api('op'), { token: bo.token, seq: 1, base: events.v, patches: [{ start: at, end: at + 3, text: 'Uno' }] })).json();
    assert.equal(op.ok, true);
    const next = await poll(ann, events.v);
    assert.deepEqual(next.ops.map((o) => o.author), [bo.person]);
    assert.equal(next.known, undefined, 'known is sent only when it changed');
    assert.equal((await post(edit.port, api('name'), { token: 'n'.repeat(22), name: 'X' })).status, 404);
  });

  await t.test('people.json contains every person who joined, and survives a restart', async () => {
    const file = join(talk, '.session', 'people.json');
    const people = await until(() => {
      try {
        const list = JSON.parse(text(file));
        return list.some((p) => p.name === 'Bob Marsh') && list;
      } catch {
        return null;
      }
    }, 'people.json to hold the rename');
    assert.deepEqual(people.map((p) => p.name), ['Ann', 'Bob Marsh', 'Cy', 'Di', 'Eve', 'Flo', 'Gus', `Maria del Carmen ${'x'.repeat(23)}`]);
    for (const p of people) assert.ok(Number.isFinite(p.first) && p.last >= p.first && Object.keys(p).sort().join() === 'color,first,last,name,person');
    assert.deepEqual(readdirSync(join(talk, '.session')).filter((n) => n.endsWith('.tmp')), []);
    await stopEdit(edit);
    edit = await startEdit(talk, { env });
    const bob = people.find((p) => p.name === 'Bob Marsh');
    assert.deepEqual((await post(edit.port, `${edit.base}.session/hello`, { name: 'bob marsh' })).json(), { taken: { name: 'Bob Marsh' } });
    const back = (await post(edit.port, `${edit.base}.session/hello`, { name: 'Bob Marsh', person: bob.person })).json();
    assert.equal(back.color, bob.color);
    assert.equal(back.known.length, people.length);
  });
});

test('the end of sharing tells the guests and keeps the session of the host', { timeout: 120_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = 'a secret of the group, long enough';
  const relay = await startRelay({ host: '127.0.0.1', secret });
  t.after(() => relay.close());
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const json = { 'content-type': 'application/json' };

  const host = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  assert.equal((await post(edit.port, api('share'), { relay: relay.url, secret })).status, 200);
  const earlier = await guestKey(edit);
  const through = (key) => (route, init) => fetch(`${relay.url}/${key}/.session/${route}`, init);
  const guest = through(earlier);
  const ben = await (await guest('hello', { method: 'POST', headers: json, body: JSON.stringify({ name: 'Ben' }) })).json();
  assert.equal(ben.host, false);
  const hostFirst = (await raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=${host.v}`)).json();
  const guestFirst = await (await guest(`events?token=${ben.token}&since=${ben.v}`)).json();
  const guestWaiting = guest(`events?token=${ben.token}&since=${guestFirst.v}`).then((r) => r.json());
  const hostWaiting = raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=${hostFirst.v}`).then((r) => r.json());
  await until(() => relay.pulled() === 1, 'the edit command to pull the poll of the guest');

  assert.deepEqual((await raw(edit.port, 'DELETE', api('share'))).json(), { link: null });
  assert.deepEqual((await guestWaiting).ended, { by: 'Ana' });
  const hostEvents = await hostWaiting;
  assert.equal(hostEvents.ended, undefined);
  assert.deepEqual(hostEvents.people.map((p) => p.name), ['Ana']);
  assert.equal((await fetch(`${relay.url}/${earlier}/index.html`)).status, 502);

  assert.equal((await post(edit.port, api('share'), {})).status, 200);
  const late = await guest(`events?token=${ben.token}&since=${ben.v}`);
  assert.equal(late.status, 410);
  assert.deepEqual((await late.json()).ended, { by: 'Ana' });
  const next = through(await guestKey(edit));
  const again = await (await next('hello', { method: 'POST', headers: json, body: JSON.stringify({ name: 'Ben', person: ben.person, token: ben.token }) })).json();
  assert.equal(again.person, ben.person);
  const after = await (await next(`events?token=${again.token}&since=${again.v}`)).json();
  assert.equal(after.ended, undefined);

  const at = DECK.indexOf('One');
  const op = (await post(edit.port, api('op'), { token: host.token, seq: 1, base: after.v, patches: [{ start: at, end: at + 3, text: 'Uno' }] })).json();
  assert.equal(op.ok, true, 'the edit command keeps running for the host');
});

test('the address of a relay is https, or http on this computer, since a guest needs a secure context', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const share = (relay) => post(edit.port, `${edit.base}.session/share`, { relay, secret: 'a secret of the group, long enough' });
  for (const relay of ['http://relay.example.org', 'http://192.168.1.4:8787', 'ftp://relay.example.org', 'relay.example.org', 'https://user:pw@relay.example.org']) {
    const answer = await share(relay);
    assert.equal(answer.status, 400, relay);
    assert.deepEqual(answer.json(), { link: null, error: 'the address of the relay must start with https://' }, relay);
  }
  for (const relay of ['https://127.0.0.1:1', 'http://127.0.0.1:1', 'http://localhost:1']) assert.equal((await share(relay)).status, 502, relay);
});

if (process.platform !== 'win32') {
  for (const signal of ['SIGINT', 'SIGHUP']) {
    test(`${signal} answers the waiting polls with ended and writes the last operation`, { timeout: 60_000 }, async (t) => {
      const { root, talk, config } = talkFolder(t);
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
      t.after(() => stopEdit(edit));
      const api = (route) => `${edit.base}.session/${route}`;
      const hello = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
      const first = (await raw(edit.port, 'GET', `${api('events')}?token=${hello.token}&since=${hello.v}`)).json();
      const answer = (await post(edit.port, api('op'), { token: hello.token, seq: 1, base: first.v, patches: [{ start: 0, end: 0, text: '<!-- last -->\n' }] })).json();
      assert.equal(answer.ok, true);
      const next = (await raw(edit.port, 'GET', `${api('events')}?token=${hello.token}&since=${first.v}`)).json();
      const waiting = raw(edit.port, 'GET', `${api('events')}?token=${hello.token}&since=${next.v}`);
      await until(() => edit.stderr.includes('Keep this window open'), 'the edit command to be ready');
      edit.child.kill(signal);
      assert.deepEqual((await waiting).json().ended, { by: 'Ana' });
      assert.equal(await edit.exited, 0);
      assert.ok(text(join(talk, 'index.html')).startsWith('<!-- last -->\n'));
    });
  }
}

test('a stop answers with ended the next poll of a page that arrives a second later', { timeout: 60_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const [ana, ben] = [(await post(edit.port, api('hello'), { name: 'Ana' })).json(), (await post(edit.port, api('hello'), { name: 'Ben' })).json()];
  const first = (await raw(edit.port, 'GET', `${api('events')}?token=${ana.token}&since=${ana.v}`)).json();
  const waiting = raw(edit.port, 'GET', `${api('events')}?token=${ana.token}&since=${first.v}`);
  const before = (await raw(edit.port, 'GET', `${api('events')}?token=${ben.token}&since=${ben.v}`)).json();
  await until(() => edit.stderr.includes('Keep this window open'), 'the edit command to be ready');
  edit.child.kill('SIGTERM');
  const { ended } = (await waiting).json();
  assert.ok(ended);
  await new Promise((done) => setTimeout(done, 1000));
  const late = await raw(edit.port, 'GET', `${api('events')}?token=${ben.token}&since=${before.v}`).catch((e) => ({ error: e.code ?? e.message }));
  assert.deepEqual(late.error ?? late.json().ended, ended);
  assert.equal(await edit.exited, 0);
});

test('a SIGTERM sent right after the address is printed stops the edit command as usual', { timeout: 60_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preload = join(root, 'signal.mjs');
  writeFileSync(preload, `const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...rest) => {
  const written = write(chunk, ...rest);
  if (String(chunk).startsWith('{"url"')) process.kill(process.pid, 'SIGTERM');
  return written;
};
`);
  const env = { ...process.env, NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`, XDG_CONFIG_HOME: config, APPDATA: config };
  const child = spawn(process.execPath, [EDIT, talk, '--no-open', '--port', '0'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'));
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdout.resume();
  const { code, signal } = await new Promise((done) => child.once('exit', (code, signal) => done({ code, signal })));
  assert.deepEqual({ code, signal }, { code: 0, signal: null }, stderr);
  assert.ok(!existsSync(join(talk, '.session', 'lock')), 'the stop removes the lock');
});

test('a request body aborted by the browser does not stop the edit command',{ timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  const answer = (await post(edit.port, api('op'), { token: hello.token, seq: 1, base: hello.v, patches: [{ start: 0, end: 0, text: '<!-- kept -->\n' }] })).json();
  assert.equal(answer.ok, true);
  for (const path of ['/x', api('media/clip.mp4')]) {
    await new Promise((done, fail) => {
      const socket = connect(edit.port, '127.0.0.1', () => {
        socket.write(`${path.endsWith('.mp4') ? 'PUT' : 'POST'} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${edit.port}\r\nContent-Length: 1000\r\n\r\nab`, () => socket.destroy());
      });
      socket.on('close', done);
      socket.on('error', fail);
    });
    for (let i = 0; i < 3; i++) assert.equal((await raw(edit.port, 'GET', `${edit.base}index.html`)).status, 200);
  }
  assert.equal(edit.child.exitCode, null, edit.stderr);
  await until(() => text(join(talk, 'index.html')).startsWith('<!-- kept -->'), 'the operation to be written');
});

test('a file made shorter while it is answered ends its connection, and the next answer is not sent in its place', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const size = 64 * 1024 * 1024;
  const file = join(talk, 'media', 'clip.mp4');
  mkdirSync(join(talk, 'media'));
  writeFileSync(file, Buffer.alloc(size, 'a'));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const get = (path) => `GET ${edit.base}${path} HTTP/1.1\r\nHost: 127.0.0.1:${edit.port}\r\n\r\n`;
  const received = await new Promise((done) => {
    const chunks = [];
    const socket = connect(edit.port, '127.0.0.1', () => socket.write(get('media/clip.mp4')));
    socket.once('data', () => {
      writeFileSync(file, 'a');
      socket.write(get('index.html'));
    });
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('error', () => {});
    socket.on('close', () => done(Buffer.concat(chunks).toString('latin1')));
  });
  const head = received.slice(0, received.indexOf('\r\n\r\n'));
  assert.match(head, new RegExp(`^HTTP/1\\.1 200 [^]*\\r\\nContent-Length: ${size}(\\r\\n|$)`));
  assert.ok(received.length - head.length - 4 < size, 'the file was made shorter before its last bytes were read');
  assert.equal(received.split('HTTP/1.1 ').length - 1, 1, 'the bytes of a second answer are not sent where the browser reads the rest of the file');
  assert.equal((await raw(edit.port, 'GET', `${edit.base}media/clip.mp4`)).text, 'a');
});

test('a file is closed when its download ends early, and is not opened for a connection that is closed', { timeout: 60_000 }, async (t) => {
  const { root, talk } = talkFolder(t);
  mkdirSync(join(talk, 'media'));
  writeFileSync(join(talk, 'media', 'clip.mp4'), Buffer.alloc(16 * 1024 * 1024));
  const edit = await start({ folder: talk, port: 0, log: () => {} });
  const opened = t.mock.method(fs, 'createReadStream');
  syncBuiltinESMExports();
  t.after(async () => {
    opened.mock.restore();
    syncBuiltinESMExports();
    await edit.close();
    rmSync(root, { recursive: true, force: true });
  });
  const download = (ends) =>
    new Promise((done) => {
      const socket = connect(edit.port, '127.0.0.1', () => socket.write(`GET /${edit.key}/media/clip.mp4 HTTP/1.1\r\nHost: 127.0.0.1:${edit.port}\r\n\r\n`));
      if (ends) socket.once('data', () => socket.destroy());
      socket.on('error', () => {}).on('close', done);
    });
  const streams = () => opened.mock.calls.map(({ result }) => result);

  await download(true);
  assert.equal(streams().length, 1);
  await until(() => streams()[0].closed, 'the file to be closed after its download ended early');

  const closes = ({ request, response, socket }) =>
    request.once('end', () => {
      response.destroy();
      socket.destroy();
    });
  subscribe('http.server.request.start', closes);
  t.after(() => unsubscribe('http.server.request.start', closes));
  await download(false);
  unsubscribe('http.server.request.start', closes);
  assert.equal((await raw(edit.port, 'GET', `/${edit.key}/media/clip.mp4`)).body.length, 16 * 1024 * 1024);
  assert.equal(streams().length, 2, 'only the complete download opened the file');
  await until(() => streams()[1].closed, 'the file to be closed after its complete download');
});

test('share requests at the same time leave no relay link running after the end of sharing', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = 'a secret of the group, long enough';
  const relay = await startRelay({ host: '127.0.0.1', secret, guestMs: 2000 });
  t.after(() => relay.close());
  const door = { held: null, arrived: () => {} };
  const through = createServer((req, res) => {
    const pass = () => {
      const { host: _, ...headers } = req.headers;
      const out = httpRequest(`${relay.url}${req.url}`, { method: req.method, headers }, (answer) => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      });
      out.on('error', () => res.destroy());
      req.pipe(out);
    };
    if (!door.held) return pass();
    door.held.then(pass);
    door.arrived();
  });
  await new Promise((done) => through.listen(0, '127.0.0.1', done));
  t.after(() => (through.closeAllConnections(), through.close()));
  const via = `http://127.0.0.1:${through.address().port}`;
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const share = `${edit.base}.session/share`;
  let link;
  const guest = () => fetch(link).then((r) => r.status);
  const unreachable = async () => {
    for (let i = 0; i < 40; i++) assert.equal(await guest(), 502, `guest request ${i}`);
  };

  const both = await Promise.all([post(edit.port, share, { relay: via, secret }), post(edit.port, share, { relay: via, secret })]);
  assert.deepEqual(both.map((r) => r.status), [200, 200]);
  link = both[1].json().link.replace(via, relay.url);
  assert.deepEqual((await raw(edit.port, 'DELETE', share)).json(), { link: null });
  await unreachable();

  let open;
  const arrived = new Promise((done) => (door.arrived = done));
  door.held = new Promise((done) => (open = done));
  const sharing = post(edit.port, share, { relay: via, secret });
  await arrived;
  const stopping = raw(edit.port, 'DELETE', share);
  door.held = null;
  open();
  const [shared, stopped] = await Promise.all([sharing, stopping]);
  assert.equal(shared.status, 200);
  link = shared.json().link.replace(via, relay.url);
  assert.deepEqual(stopped.json(), { link: null });
  assert.deepEqual((await raw(edit.port, 'GET', share)).json(), { link: null }, 'a stop sent during a share ends it');
  await unreachable();
});

test('the saved secret of the relay is sent only to the saved address', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = 'a secret of the group, long enough';
  const relay = await startRelay({ host: '127.0.0.1', secret });
  t.after(() => relay.close());
  const seen = [];
  const other = createServer((req, res) => {
    seen.push(req.headers.authorization ?? '');
    res.writeHead(401).end();
  });
  await new Promise((done) => other.listen(0, '127.0.0.1', done));
  t.after(() => other.close());
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const share = `${edit.base}.session/share`;
  assert.equal((await post(edit.port, share, { relay: relay.url, secret })).status, 200);
  assert.deepEqual((await raw(edit.port, 'DELETE', share)).json(), { link: null });

  const moved = await post(edit.port, share, { relay: `http://127.0.0.1:${other.address().port}` });
  assert.equal(moved.status, 400);
  assert.match(moved.json().error, /secret/);
  assert.deepEqual(seen, [], 'the saved secret reached another address');
  assert.equal((await post(edit.port, share, {})).status, 200);
  assert.equal(JSON.parse(text(join(config, 'tycho-talk', 'relay.json'))).relay, relay.url);
});

test('the relay saved under the former config folder beeson-slides is read while tycho-talk has none', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = 'a secret of the group, long enough';
  const relay = await startRelay({ host: '127.0.0.1', secret });
  t.after(() => relay.close());
  mkdirSync(join(config, 'beeson-slides'), { recursive: true });
  writeFileSync(join(config, 'beeson-slides', 'relay.json'), JSON.stringify({ relay: relay.url, secret }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const share = `${edit.base}.session/share`;
  assert.equal((await post(edit.port, share, {})).json().link, `${relay.url}/${await guestKey(edit)}/index.html?edit&session`);
  assert.deepEqual((await raw(edit.port, 'DELETE', share)).json(), { link: null });
  assert.equal(existsSync(join(config, 'tycho-talk', 'relay.json')), false);
});

test('.session/ is ignored by git in a talk whose .gitignore does not name it', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(talk, '.gitignore'), 'node_modules/\n*.pdf\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const git = (...args) => spawnSync('git', args, { cwd: talk, encoding: 'utf8', env });
  const hasGit = git('init', '-q').status === 0;
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  assert.equal((await post(edit.port, `${edit.base}.session/hello`, { name: 'Ana' })).status, 200);
  assert.equal(text(join(talk, '.session', '.gitignore')), '*\n');
  if (hasGit) assert.deepEqual(git('status', '--porcelain', '-uall').stdout.split('\n').filter((l) => l.includes('.session')), []);
});

test('a dot folder or node_modules is not served under another spelling of its path, such as a trailing dot or a short name of Windows', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(talk, '.git'));
  writeFileSync(join(talk, '.git', 'config'), 'token');
  mkdirSync(join(talk, 'node_modules', 'x'), { recursive: true });
  writeFileSync(join(talk, 'node_modules', 'x', 'index.js'), 'x');
  if (process.platform !== 'win32') {
    symlinkSync(join(talk, '.git'), join(talk, 'GIT~1'));
    symlinkSync(join(talk, 'node_modules'), join(talk, 'NODE_M~1'));
  }
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const paths = ['node_modules./x/index.js', 'node_modules%20/x/index.js', '.git./config', 'index.html.', 'index.html%20'];
  if (process.platform !== 'win32') paths.push('GIT~1/config', 'NODE_M~1/x/index.js');
  for (const path of paths) assert.equal((await raw(edit.port, 'GET', `${edit.base}${path}`)).status, 404, path);
});

test('a page that knows the client id of another page cannot act as this page', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = async (body) => (await post(edit.port, api('hello'), body)).json();
  const ann = await hello({ name: 'Ann' });
  const bo = await hello({ name: 'Bo' });
  assert.match(ann.token ?? '', /^[A-Za-z0-9_-]{22,}$/, 'hello gives the page a secret token');
  assert.notEqual(ann.token, ann.client);
  const id = bo.people.find((p) => p.name === 'Ann').client;
  const as = { client: id, token: id };
  const poll = async () => (await raw(edit.port, 'GET', `${api('events')}?client=${bo.client}&token=${bo.token}&since=${bo.v}`)).json();
  assert.equal((await post(edit.port, api('presence'), { ...as, state: 'spoofed' })).status === 200, false, 'presence as Ann');
  const op = (await post(edit.port, api('op'), { ...as, seq: 1, base: bo.v, patches: [{ start: 0, end: 0, text: '<!-- spoofed -->' }] })).json();
  assert.equal(op.ok, false, 'an operation as Ann');
  assert.equal((await post(edit.port, api('name'), { ...as, name: 'Mallory' })).status === 200, false, 'a new name of Ann');
  assert.equal((await raw(edit.port, 'GET', `${api('events')}?client=${id}&token=${id}&since=${bo.v}`)).status, 404, 'the events of Ann');
  const again = await hello({ name: 'Bo', person: bo.person, ...as });
  assert.notEqual(again.client, id, 'a hello that takes the page of Ann');
  await post(edit.port, api('bye'), as);
  const events = await poll();
  const seen = events.presence.find((p) => p.client === id);
  assert.ok(seen, 'Ann is still present after a bye in her name');
  assert.equal(seen.name, 'Ann');
  assert.equal(seen.state, null);
  assert.ok(!readFileSync(join(talk, 'index.html'), 'utf8').includes('spoofed'));
});

test('guests cannot fill the places of a session, and a page that never polls is dropped', { timeout: 120_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const secret = 'a secret of the group, long enough';
  const relay = await startRelay({ host: '127.0.0.1', secret });
  t.after(() => relay.close());
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = async (body) => (await post(edit.port, api('hello'), body)).json();
  const guest = async (body) => {
    const answer = await fetch(`${relay.url}/${await guestKey(edit)}/.session/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: answer.status, body: await answer.json() };
  };
  assert.equal((await post(edit.port, api('share'), { relay: relay.url, secret })).status, 200);

  await t.test('a page that never polls is dropped after a few seconds', async () => {
    const quiet = await hello({ name: 'Quinn' });
    const watcher = await hello({ name: 'Wes' });
    assert.ok(watcher.people.some((p) => p.client === quiet.client));
    await until(async () => !(await hello({ name: 'Wes', person: watcher.person, token: watcher.token })).people.some((p) => p.client === quiet.client), 'the page that never polls to be dropped', 15_000);
  });

  await t.test('one person through the relay keeps a few pages at most', async () => {
    const person = 'P'.repeat(22);
    let last;
    for (let i = 0; i < 20; i++) last = await guest({ name: 'Pat', person });
    assert.equal(last.status, 200);
    const pages = last.body.people.filter((p) => p.person === person).length;
    assert.ok(pages <= 8, `Pat holds ${pages} pages`);
  });

  await t.test('the host joins after guests took every place that they may take', async () => {
    for (let i = 0; i < 64; i++) await guest({ name: `Guest ${i}`, person: `${String(i).padStart(2, '0')}${'g'.repeat(20)}` });
    const host = await post(edit.port, api('hello'), { name: 'Ana' });
    assert.equal(host.status, 200, host.text);
  });
});

test('an operation that arrives during the stop is refused rather than lost', { timeout: 60_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  const first = (await raw(edit.port, 'GET', `${api('events')}?token=${hello.token}&since=${hello.v}`)).json();
  const waiting = raw(edit.port, 'GET', `${api('events')}?token=${hello.token}&since=${first.v}`);
  await until(() => edit.stderr.includes('Keep this window open'), 'the edit command to be ready');
  edit.child.kill('SIGTERM');
  assert.ok((await waiting).json().ended);
  const late = await post(edit.port, api('op'), { token: hello.token, seq: 1, base: first.v, patches: [{ start: 0, end: 0, text: '<!-- late -->\n' }] });
  assert.equal(await edit.exited, 0);
  const kept = text(join(talk, 'index.html')).startsWith('<!-- late -->\n');
  const refused = late.status !== 200 || late.json().ok === false;
  assert.ok(kept || refused, `the late operation was answered ${late.status} ${late.text} and is not in index.html`);
});

test('a second start in the same talk folder hands over the address of the first', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: config, APPDATA: config };
  const first = await startEdit(talk, { env });
  t.after(() => stopEdit(first));
  const second = await startEdit(talk, { env });
  t.after(() => stopEdit(second));
  assert.equal(second.port, first.port, 'the second start prints the address of the first');
  assert.equal(second.url, first.url);
  assert.equal(await second.exited, 0);
  assert.equal(first.child.exitCode, null, 'the first edit command goes on');
  first.child.kill('SIGKILL');
  await first.exited;
  const third = await startEdit(talk, { env });
  t.after(() => stopEdit(third));
  assert.equal((await raw(third.port, 'GET', `${third.base}index.html`)).status, 200);
  assert.equal(third.child.exitCode, null);
});

test('a lock of an edit command that died does not stop a new start on its port, when another process has taken its process id', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: config, APPDATA: config };
  const first = await startEdit(talk, { env });
  const port = first.port;
  await stopEdit(first);
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
  t.after(() => other.kill());
  mkdirSync(join(talk, '.session'), { recursive: true });
  writeFileSync(join(talk, '.session', 'lock'), JSON.stringify({ pid: other.pid, port, root: realpathSync.native(talk) }));
  const second = await startEdit(talk, { env, port });
  t.after(() => stopEdit(second));
  const answer = await raw(second.port, 'GET', `${second.base}index.html`).catch(() => null);
  assert.equal(answer?.status, 200, `the new start serves the deck. ${second.stderr}`);
  assert.equal(second.child.exitCode, null, 'the new edit command goes on');
});

const SECRET = 'a secret of the group, long enough';

test('a Ctrl+C while a start with --relay waits for the relay keeps the acknowledged operations', { timeout: 60_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sockets = [];
  const hanging = createNetServer((socket) => sockets.push(socket));
  await new Promise((done) => hanging.listen(0, '127.0.0.1', done));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    hanging.close();
  });
  const free = createNetServer();
  await new Promise((done) => free.listen(0, '127.0.0.1', done));
  const port = free.address().port;
  await new Promise((done) => free.close(done));
  const env = { ...process.env, TYCHO_TALK_RELAY_SECRET: SECRET, XDG_CONFIG_HOME: config, APPDATA: config };
  const child = spawn(process.execPath, [EDIT, talk, '--no-open', '--port', String(port), '--relay', `http://127.0.0.1:${hanging.address().port}`], { env, stdio: 'ignore' });
  const exited = new Promise((done) => child.once('exit', (code, signal) => done({ code, signal })));
  t.after(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'));
  const key = await until(() => existsSync(join(talk, '.session', 'key')) && text(join(talk, '.session', 'key')).trim(), 'the key of the session');
  const api = (route) => `/${key}/.session/${route}`;
  const hello = await until(() => post(port, api('hello'), { name: 'Ana' }).then((r) => r.status === 200 && r.json(), () => null), 'the hello of a page');
  await until(() => sockets.length > 0, 'the edit command to ask the relay for a registration');
  const op = (await post(port, api('op'), { token: hello.token, seq: 1, base: hello.v, patches: [{ start: 0, end: 0, text: '<!-- kept -->\n' }] })).json();
  assert.equal(op.ok, true);
  child.kill('SIGINT');
  assert.equal((await exited).signal, null, 'the edit command was ended by the signal without its stop');
  assert.ok(text(join(talk, 'index.html')).startsWith('<!-- kept -->\n'), 'the acknowledged operation is in index.html');
});

test('hellos and byes of many pages do not log out a page that is present', { timeout: 120_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const host = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  assert.equal((await raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=${host.v}`)).status, 200);
  const person = 'G'.repeat(22);
  for (let i = 0; i < 1030; i += 10) {
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        const page = (await post(edit.port, api('hello'), { name: 'Gus', person })).json();
        await post(edit.port, api('bye'), { token: page.token });
      }),
    );
  }
  const op = (await post(edit.port, api('op'), { token: host.token, seq: 1, base: host.v, patches: [{ start: 0, end: 0, text: '<!-- a -->' }] })).json();
  assert.equal(op.ok, true, `the operation of the host was answered ${JSON.stringify(op)}`);
  assert.equal((await raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=`)).status, 200, 'the events of the host');
});

test('a second start refuses to run while the first edit command does not answer', { timeout: 60_000, skip: process.platform === 'win32' && 'SIGSTOP' }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: config, APPDATA: config };
  const first = await startEdit(talk, { env });
  t.after(() => stopEdit(first));
  first.child.kill('SIGSTOP');
  try {
    const second = await startEdit(talk, { env: { ...env, TYCHO_TALK_LOCK_TIMEOUT_MS: '300' } });
    t.after(() => stopEdit(second));
    assert.equal(second.port, first.port, 'the second start runs beside the first');
    assert.equal(await second.exited, 0);
    assert.match(second.stderr, /does not answer/);
  } finally {
    first.child.kill('SIGCONT');
  }
  assert.equal((await raw(first.port, 'GET', `${first.base}index.html`)).status, 200);
});

test('a guest who knows the person id of the host cannot rename the host or drop its pages', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const guest = async (body) => (await fetch(`${relay.url}/${await guestKey(edit)}/.session/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const host = (await post(edit.port, api('hello'), { name: 'Claudio' })).json();
  assert.equal((await raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=${host.v}`)).status, 200);
  assert.equal((await post(edit.port, api('share'), { relay: relay.url, secret: SECRET })).status, 200);

  const mallory = await guest({ name: 'Mallory', person: host.person });
  assert.equal(mallory.name, 'Claudio');
  assert.deepEqual(mallory.known.map((p) => p.name), ['Claudio'], 'the host is renamed by a guest');
  for (let i = 0; i < 8; i++) await guest({ name: 'claudio', claim: true });
  assert.equal((await raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=`)).status, 200, 'the page of the host is dropped for a page of a guest');
});

test('names that look the same as a name present, or that show nothing, are refused', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const hello = (name) => post(edit.port, `${edit.base}.session/hello`, { name });
  assert.equal((await hello('Claudio')).status, 200);
  for (const name of ['Claudio\u200b', 'Cl\u00adaudio', 'Ｃｌａｕｄｉｏ', 'Claudio\u202e', '\u2067Claudio', 'Clau\u200ddio']) {
    assert.deepEqual((await hello(name)).json(), { taken: { name: 'Claudio' } }, JSON.stringify(name));
  }
  for (const name of ['\u200b', '\u202e\u200d', '\ufe0f', '\u2066 \u00ad']) assert.equal((await hello(name)).status, 400, JSON.stringify(name));
  for (const name of ['👨\u200d👩\u200d👧 Ana', '❤\ufe0f Bo', 'سارا', 'דנה', 'نیک\u200cنام', '🏴\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f} Ian']) {
    const answer = await hello(name);
    assert.equal(answer.status, 200, JSON.stringify(name));
    assert.equal(answer.json().name, name);
  }
});

test('a move of the sharing to another relay tells the guests of the first relay that the session ended', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => first.close());
  const second = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => second.close());
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const events = (relay, who, since) => fetch(`${relay.url}/${key}/.session/events?token=${who.token}&since=${since}`).then(async (r) => (r.status === 200 ? r.json() : { status: r.status, text: await r.text() }));
  await post(edit.port, api('hello'), { name: 'Ana' });
  assert.equal((await post(edit.port, api('share'), { relay: first.url, secret: SECRET })).status, 200);
  const key = await guestKey(edit);
  const ben = await (await fetch(`${first.url}/${key}/.session/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ben' }) })).json();
  const seen = await events(first, ben, ben.v);
  const waiting = events(first, ben, seen.v);
  await until(() => first.pulled() === 1, 'the edit command to pull the poll of the guest');
  assert.equal((await post(edit.port, api('share'), { relay: second.url, secret: SECRET })).status, 200);
  assert.deepEqual((await waiting).ended, { by: 'Ana' }, 'the waiting poll of the guest');
  assert.deepEqual((await events(second, ben, seen.v)).ended, { by: 'Ana' }, 'a poll of the guest through the new relay');
});

test('a write of index.html that keeps failing is told to the pages, and the text is kept at the stop', { timeout: 120_000, skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'a folder without write permission' }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  const writable = () => chmodSync(talk, 0o755);
  t.after(() => {
    writable();
    rmSync(root, { recursive: true, force: true });
  });
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const host = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  let since = host.v;
  const told = (test, what) =>
    until(async () => {
      const answer = (await raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=${since}`)).json();
      since = answer.v;
      return answer.writeError !== undefined && test(answer.writeError) && answer;
    }, what, 60_000);
  const op = async (seq, text) => {
    const answer = (await post(edit.port, api('op'), { token: host.token, seq, base: since, patches: [{ start: 0, end: 0, text }] })).json();
    assert.equal(answer.ok, true);
  };

  chmodSync(talk, 0o555);
  await op(1, '<!-- one -->\n');
  const failed = await told((e) => e !== null, 'the pages to be told that index.html is not written');
  assert.equal(failed.writeError.unwritten, 1);
  assert.match(failed.writeError.message, /EACCES|EPERM/);
  writable();
  await told((e) => e === null, 'the pages to be told that index.html is written again');
  assert.ok(text(join(talk, 'index.html')).startsWith('<!-- one -->\n'));

  chmodSync(talk, 0o555);
  await op(2, '<!-- two -->\n');
  await told((e) => e !== null, 'the pages to be told again');
  edit.child.kill('SIGTERM');
  assert.equal(await edit.exited, 1);
  assert.ok(!text(join(talk, 'index.html')).startsWith('<!-- two -->'));
  const kept = readdirSync(join(talk, '.session')).filter((n) => /^unwritten-.*\.html$/.test(n));
  assert.equal(kept.length, 1, 'the text of the session is kept beside index.html');
  assert.ok(edit.stderr.includes(join(talk, '.session', kept[0])), edit.stderr);
  assert.ok(text(join(talk, '.session', kept[0])).startsWith('<!-- two -->\n<!-- one -->\n'));
});

test('a media upload needs the token of a page that is present', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const put = (query) => raw(edit.port, 'PUT', api(`media/plot.png${query}`), { body: 'png' });
  const ana = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  const ben = (await post(edit.port, api('hello'), { name: 'Ben' })).json();
  await post(edit.port, api('bye'), { token: ben.token });
  for (const [query, what] of [['', 'without a token'], [`?token=${'n'.repeat(22)}`, 'with an unknown token'], [`?token=${ben.token}`, 'with the token of a page that left']]) {
    const answer = await put(query);
    assert.equal(answer.status, 404, what);
    assert.deepEqual(answer.json(), { error: 'say hello first' }, what);
  }
  assert.equal(existsSync(join(talk, 'figures')) && readdirSync(join(talk, 'figures')).length, false, 'a refused upload is written');
  assert.deepEqual((await put(`?token=${ana.token}`)).json(), { path: 'figures/plot.png' });
});

test('the uploads of a run are limited in count and in bytes, and a file sent again is not counted', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { TYCHO_TALK_UPLOADS_MAX: '3', TYCHO_TALK_UPLOADS_MAX_BYTES: String(2 * 1024 * 1024), XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const { token } = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  const put = (name, body, headers) => raw(edit.port, 'PUT', api(`media/${name}?token=${token}`), { body, headers });
  const hashed = (body) => ({ 'x-content-sha256': createHash('sha256').update(body).digest('hex') });
  const big = Buffer.alloc(1024 * 1024 + 1, 1);
  assert.equal((await put('big.png', big)).status, 200);
  const over = await put('bigger.png', big);
  assert.equal(over.status, 413);
  assert.match(over.json().error, /^the session took 1 MB of new files already, and it takes at most 2 MB/);
  assert.equal((await put('a.png', 'a', hashed('a'))).status, 200);
  assert.equal((await put('b.png', 'b')).status, 200);
  assert.deepEqual((await put('a.png', 'a', hashed('a'))).json(), { path: 'figures/a.png' }, 'a file sent again is refused');
  const many = await put('c.png', 'c');
  assert.equal(many.status, 413);
  assert.match(many.json().error, /^the session took 3 new files already/);
  assert.deepEqual(['big.png', 'bigger.png', 'a.png', 'b.png', 'c.png'].map((n) => existsSync(join(talk, 'figures', n))), [true, false, true, true, false]);
});

test('a media upload takes every type of picture and video that the editor takes, and serves it with its type', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const { token } = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  for (const [ext, type] of [['bmp', 'image/bmp'], ['m4v', 'video/mp4'], ['mov', 'video/quicktime'], ['ogv', 'video/ogg']]) {
    const answer = await raw(edit.port, 'PUT', api(`media/clip.${ext}?token=${token}`), { body: 'bytes' });
    assert.equal(answer.status, 200, `${ext}: ${answer.text}`);
    const path = `${ext === 'bmp' ? 'figures' : 'videos'}/clip.${ext}`;
    assert.deepEqual(answer.json(), { path });
    const served = await raw(edit.port, 'GET', `${edit.base}${path}`);
    assert.equal(served.status, 200, ext);
    assert.equal(served.headers['content-type'], type, ext);
  }
});

test('a media upload through the relay is limited to 16 MB, and one of the host to 64 MB', { timeout: 120_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, bodyBytes: 32 * 1024 * 1024 });
  t.after(() => relay.close());
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const host = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  assert.equal((await post(edit.port, api('share'), { relay: relay.url, secret: SECRET })).status, 200);
  const link = `${relay.url}/${await guestKey(edit)}/`;
  const guest = await (await fetch(`${link}.session/hello`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ben' }) })).json();
  const body = Buffer.alloc(16 * 1024 * 1024 + 1);
  const relayed = await fetch(`${link}.session/media/big.mp4?token=${guest.token}`, { method: 'PUT', body });
  assert.equal(relayed.status, 413);
  assert.match((await relayed.json()).error, /16 MB/);
  const direct = await raw(edit.port, 'PUT', api(`media/big.mp4?token=${host.token}`), { body });
  assert.deepEqual(direct.json(), { path: 'videos/big.mp4' });
  assert.deepEqual(readdirSync(join(talk, 'videos')), ['big.mp4']);
});

test('a page whose last poll was delayed is dropped 40 s after this poll arrived, not 40 s after its answer', { timeout: 180_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, TYCHO_TALK_POLL_HOLD_MS: '2000', TYCHO_TALK_GONE_MS: '6000' } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = async (name) => (await post(edit.port, api('hello'), { name })).json();
  const poll = (who, since) => raw(edit.port, 'GET', `${api('events')}?token=${who.token}&since=${since}`).then((r) => r.json());
  const wes = await hello('Wes');
  const ann = await hello('Ann');
  const bo = await hello('Bo');
  const at = DECK.indexOf('One');
  assert.equal((await post(edit.port, api('op'), { token: wes.token, seq: 1, base: wes.v, patches: [{ start: at, end: at + 3, text: 'Uno' }] })).json().ok, true);
  await poll(bo, bo.v);
  const annSeen = await poll(ann, ann.v);

  const seen = [];
  let watching = true;
  void (async () => {
    let since = wes.v;
    while (watching) {
      const answer = await poll(wes, since);
      since = answer.v;
      seen.push(answer.people.map((p) => p.name));
    }
  })().catch(() => {});
  t.after(() => (watching = false));

  const held = poll(ann, annSeen.v);
  await raw(edit.port, 'GET', `${edit.base}index.html`);
  assert.ok((await poll(bo, bo.v)).ops.length > 0, 'the last poll of Bo is answered at once');
  await held;
  const gone = await until(() => seen.find((names) => !names.includes('Bo')), 'Bo to be dropped', 90_000);
  watching = false;
  assert.deepEqual(gone, ['Wes'], 'Ann, whose last request arrived before the one of Bo, is dropped no later than Bo');
  assert.ok(seen.every((names) => names.includes('Wes')), 'a page that polls at each answer stays');
});

test('End session tells a guest whose poll is on its way that the session ended', { timeout: 120_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config, TYCHO_TALK_END_WAIT_MS: '600000' } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const host = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  assert.equal((await post(edit.port, api('share'), { relay: relay.url, secret: SECRET })).status, 200);
  const link = `${relay.url}/${await guestKey(edit)}/`;
  const guest = (route, init) => fetch(`${link}.session/${route}`, init);
  const ben = await (await guest('hello', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ben' }) })).json();
  const hostFirst = (await raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=${host.v}`)).json();
  const benFirst = await (await guest(`events?token=${ben.token}&since=${ben.v}`)).json();
  const hostWaiting = raw(edit.port, 'GET', `${api('events')}?token=${host.token}&since=${hostFirst.v}`).then((r) => r.json());
  const ending = raw(edit.port, 'DELETE', api('share'));
  assert.deepEqual((await hostWaiting).people.map((p) => p.name), ['Ana'], 'the guests are ended');
  const late = await guest(`events?token=${ben.token}&since=${benFirst.v}`);
  const text = await late.text();
  assert.equal(late.status, 200, text);
  assert.deepEqual(JSON.parse(text).ended, { by: 'Ana' });
  assert.deepEqual((await ending).json(), { link: null });
  assert.equal((await fetch(`${link}index.html`)).status, 502);
});

test('after End session the next sharing has a new link, which a restart keeps, and the earlier link is refused', { timeout: 120_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
  t.after(() => relay.close());
  const env = { XDG_CONFIG_HOME: config, APPDATA: config };
  let edit = await startEdit(talk, { env });
  t.after(() => stopEdit(edit));
  const share = async (body = {}) => (await post(edit.port, `${edit.base}.session/share`, body)).json().link;
  const end = async () => assert.deepEqual((await raw(edit.port, 'DELETE', `${edit.base}.session/share`)).json(), { link: null });
  const page = (link) => fetch(link, { headers: { accept: 'text/html' }, redirect: 'manual' });
  const hello = (link, name) => fetch(new URL('.session/hello', link), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  const refused = async (link, what) => {
    const answer = await hello(link, 'Mia');
    assert.deepEqual([answer.status, await answer.json()], [410, { ended: { by: 'Ana' } }], what);
    assert.equal((await page(link)).status, 502, what);
  };
  await post(edit.port, `${edit.base}.session/hello`, { name: 'Ana' });

  const first = await share({ relay: relay.url, secret: SECRET });
  assert.ok(!first.includes(edit.key), 'the link does not contain the key of the local address');
  assert.equal(await share(), first, 'a second sharing without End session has the same link');
  const ben = await (await hello(first, 'Ben')).json();
  const events = (since) => fetch(new URL(`.session/events?token=${ben.token}&since=${since}`, first)).then((r) => r.json());
  const waiting = events((await events(ben.v)).v);
  await until(() => relay.pulled() === 1, 'the edit command to pull the poll of the guest');
  await end();
  assert.deepEqual((await waiting).ended, { by: 'Ana' }, 'the guest who is connected');
  await refused(first, 'the earlier link while the session is not shared');

  const second = await share();
  assert.notEqual(second, first);
  await refused(first, 'the earlier link while the next session is shared');
  assert.equal((await hello(second, 'Cleo')).status, 200);
  assert.equal((await raw(edit.port, 'GET', `${edit.base}index.html`)).status, 200, 'the local address of the host');
  const { key } = edit;
  await stopEdit(edit);

  edit = await startEdit(talk, { env });
  assert.equal(edit.key, key, 'the local address after a restart');
  assert.equal(await share(), second, 'the link after a restart without End session');
  assert.equal((await hello(second, 'Cleo')).status, 200);
  await post(edit.port, `${edit.base}.session/hello`, { name: 'Ana', claim: true });
  await end();
  await stopEdit(edit);

  edit = await startEdit(talk, { env });
  const third = await share();
  assert.ok(![first, second].includes(third), 'the link after End session and a restart');
  await refused(second, 'the earlier link after a restart');
});

const noChmod = (process.platform === 'win32' || process.getuid?.() === 0) && 'chmod does not refuse a write on Windows or to root';
for (const [what, mode, told] of [
  ['the folder of the key is only readable', 0o600, undefined],
  ['the key can be neither deleted nor overwritten', 0o400, /^the session has ended, but the file \.session\/guest-key .* could not be deleted/],
]) {
  test(`End session ends the sharing and the next one has a new link while ${what}`, { timeout: 120_000, skip: noChmod }, async (t) => {
    const { root, talk, config } = talkFolder(t);
    const folder = join(talk, '.session');
    const file = join(folder, 'guest-key');
    const refuse = () => (chmodSync(file, mode), chmodSync(folder, 0o555));
    const allow = () => (chmodSync(folder, 0o755), existsSync(file) && chmodSync(file, 0o600));
    t.after(() => (allow(), rmSync(root, { recursive: true, force: true })));
    const relay = await startRelay({ host: '127.0.0.1', secret: SECRET });
    t.after(() => relay.close());
    const env = { XDG_CONFIG_HOME: config, APPDATA: config };
    let edit = await startEdit(talk, { env });
    t.after(() => stopEdit(edit));
    const share = async (body = {}) => (await post(edit.port, `${edit.base}.session/share`, body)).json().link;
    const guest = (link, route, body) => fetch(new URL(`.session/${route}`, link), body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    await post(edit.port, `${edit.base}.session/hello`, { name: 'Ana' });
    const first = await share({ relay: relay.url, secret: SECRET });
    const ben = await (await guest(first, 'hello', { name: 'Ben' })).json();
    const seen = await (await guest(first, `events?token=${ben.token}&since=${ben.v}`)).json();
    const waiting = guest(first, `events?token=${ben.token}&since=${seen.v}`).then((r) => r.json());
    await until(() => relay.pulled() === 1, 'the edit command to pull the poll of the guest');

    refuse();
    const end = await raw(edit.port, 'DELETE', `${edit.base}.session/share`);
    assert.equal(end.status, 200, end.text);
    assert.equal(end.json().link, null);
    if (told) assert.match(end.json().error, told);
    else assert.equal(end.json().error, undefined);
    assert.deepEqual((await waiting).ended, { by: 'Ana' });
    const refused = async (when) => {
      assert.equal((await fetch(first)).status, 502, when);
      assert.equal((await guest(first, 'hello', { name: 'Ben' })).status, 410, when);
    };
    await refused('after End session');
    const second = await share();
    assert.notEqual(second, first);
    assert.equal(await share(), second, 'a second sharing without End session has the same link');
    assert.equal((await guest(second, 'hello', { name: 'Cleo' })).status, 200);
    await refused('while the next session is shared');
    allow();
    await stopEdit(edit);

    edit = await startEdit(talk, { env });
    const third = await share();
    assert.notEqual(third, first, 'the link after a restart');
    if (!told) assert.equal(third, second, 'the link after a restart without End session');
    await refused('after a restart');
  });
}

test('the link is new after a restart when the edit command is ended while End session waits for the relay', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const relay = await startRelay({ host: '127.0.0.1', secret: SECRET, guestMs: 2000 });
  t.after(() => relay.close());
  const door = { shut: false, asked: '' };
  const through = createNetServer((near) => {
    const far = connect(Number(new URL(relay.url).port), '127.0.0.1');
    near.on('data', (data) => (door.shut ? (door.asked += data) : far.write(data)));
    far.on('data', (data) => door.shut || near.write(data));
    for (const [one, other] of [[near, far], [far, near]]) one.on('error', () => other.destroy()).on('close', () => other.destroy());
  });
  await new Promise((done) => through.listen(0, '127.0.0.1', done));
  t.after(() => through.close());
  const env = { XDG_CONFIG_HOME: config, APPDATA: config };
  let edit = await startEdit(talk, { env });
  t.after(() => stopEdit(edit));
  const share = async (body = {}) => (await post(edit.port, `${edit.base}.session/share`, body)).json().link;
  const first = await share({ relay: `http://127.0.0.1:${through.address().port}`, secret: SECRET });
  assert.ok(first);

  door.shut = true;
  const end = raw(edit.port, 'DELETE', `${edit.base}.session/share`).catch(() => null);
  await until(() => door.asked.includes('DELETE /host/'), 'End session to ask the relay');
  edit.child.kill('SIGKILL');
  await edit.exited;
  await end;
  door.shut = false;

  edit = await startEdit(talk, { env });
  const second = await share();
  assert.ok(second);
  assert.notEqual(second, first);
  assert.equal((await fetch(second)).status, 200);
  assert.equal((await fetch(first)).status, 504);
});

test('a request of a page of another site is refused at the local address, apart from opening the deck', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(talk, 'tex.js'), 'window.beesonTex = {};');
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const other = 'https://another.example';
  const own = `http://127.0.0.1:${edit.port}`;
  const site = (value, mode, dest) => ({ 'sec-fetch-site': value, 'sec-fetch-mode': mode, 'sec-fetch-dest': dest });
  const json = { 'content-type': 'application/json' };
  const hello = (headers) => ['POST', '.session/hello', { headers: { ...json, ...headers }, body: '{"name":"Ana"}' }];
  for (const [what, [method, path, init], status] of [
    ['a script of another site', ['GET', 'tex.js', { headers: site('cross-site', 'no-cors', 'script') }], 403],
    ['a script of another port of this computer', ['GET', 'tex.js', { headers: site('same-site', 'no-cors', 'script') }], 403],
    ['a frame', ['GET', 'index.html', { headers: site('cross-site', 'navigate', 'iframe') }], 403],
    ['a form', ['POST', '.session/pptx?mode=dark', { headers: { origin: other, ...site('cross-site', 'navigate', 'document') } }], 403],
    ['a post', ['POST', '.session/pptx?mode=dark', { headers: { origin: other, ...site('cross-site', 'no-cors', 'empty') } }], 403],
    ['a post of a browser without Sec-Fetch-Site', ['POST', '.session/pptx?mode=dark', { headers: { origin: other } }], 403],
    ['a post of a page without an origin', ['POST', '.session/pptx?mode=dark', { headers: { origin: 'null' } }], 403],
    ['a poll', ['GET', '.session/events?token=t&since=v', { headers: { origin: other, ...site('cross-site', 'cors', 'empty') } }], 403],
    ['a hello', hello({ origin: other }), 403],
    ['no export has started', ['GET', '.session/pptx', {}], 404],
    ['a link to the deck', ['GET', 'index.html', { headers: site('cross-site', 'navigate', 'document') }], 200],
    ['the typed address', ['GET', 'index.html', { headers: site('none', 'navigate', 'document') }], 200],
    ['a script of the deck', ['GET', 'tex.js', { headers: site('same-origin', 'no-cors', 'script') }], 200],
    ['the page of the host', hello({ origin: own, ...site('same-origin', 'cors', 'empty') }), 200],
    ['the page of the host in a browser without Sec-Fetch-Site', hello({ origin: own }), 200],
  ])
    assert.equal((await raw(edit.port, method, `${edit.base}${path}`, init)).status, status, what);
});

test('a start without --port takes the port of the last start in the talk folder, then the default port, then any port', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { XDG_CONFIG_HOME: config, APPDATA: config };
  const first = await startEdit(talk, { env });
  await stopEdit(first);
  const second = await startEdit(talk, { env, port: null });
  t.after(() => stopEdit(second));
  assert.equal(second.port, first.port);
  await stopEdit(second);
  const busy = createNetServer();
  await new Promise((done, fail) => busy.once('error', fail).listen(first.port, '127.0.0.1', done));
  t.after(() => busy.close());
  const third = await startEdit(talk, { env, port: null });
  t.after(() => stopEdit(third));
  assert.notEqual(third.port, first.port);
  assert.equal(text(join(talk, '.session', 'port')), `${third.port}\n`);
});

test('a page that said bye is not brought back by a poll or a presence that arrives after it', { timeout: 60_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = async (body) => (await post(edit.port, api('hello'), body)).json();
  const poll = (who) => raw(edit.port, 'GET', `${api('events')}?token=${who.token}&since=${who.v}`);
  const ana = await hello({ name: 'Ana' });
  const ben = await hello({ name: 'Ben' });
  await post(edit.port, api('bye'), { token: ben.token });
  assert.equal((await post(edit.port, api('presence'), { token: ben.token, state: { slide: 1 } })).status, 404, 'a presence after the bye');
  assert.equal((await poll(ben)).status, 404, 'a poll after the bye');
  assert.deepEqual((await poll(ana)).json().people.map((p) => p.name), ['Ana'], 'the people after the bye of Ben');
  const back = await hello({ name: 'Ben', person: ben.person, token: ben.token });
  assert.equal(back.client, ben.client);
  assert.deepEqual(back.people.map((p) => p.name), ['Ana', 'Ben']);
});

test('a page is answered at most ten times a second while operations come back to back', { timeout: 120_000 }, async (t) => {
  const ANSWERS = 4;
  const MOST_ANSWERS_PER_SECOND = 10;
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const api = (route) => `${edit.base}.session/${route}`;
  const ana = (await post(edit.port, api('hello'), { name: 'Ana' })).json();
  const ben = (await post(edit.port, api('hello'), { name: 'Ben' })).json();
  let since = (await raw(edit.port, 'GET', `${api('events')}?token=${ana.token}&since=${ana.v}`)).json().v;
  const started = performance.now();
  let answers = 0;
  const polling = (async () => {
    while (answers < ANSWERS) {
      since = (await raw(edit.port, 'GET', `${api('events')}?token=${ana.token}&since=${since}`)).json().v;
      answers++;
    }
    return performance.now();
  })();
  const at = DECK.indexOf('</body>');
  let v = ben.v;
  for (let seq = 1; answers < ANSWERS; seq++) {
    const answer = (await post(edit.port, api('op'), { token: ben.token, seq, base: v, patches: [{ start: at, end: at, text: `<i>${seq}</i>` }] })).json();
    assert.equal(answer.ok, true);
    v = answer.v;
  }
  const span = (await polling) - started;
  assert.ok(span >= ((answers - 1) * 1000) / MOST_ANSWERS_PER_SECOND, `${answers} answers in ${Math.round(span)} ms`);
});

test('a hello that retires the token of a closed page refuses the operations and the polls of this page that arrive after it', { timeout: 90_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const call = async (route, body) => (await post(edit.port, `${edit.base}.session/${route}`, body)).json();
  const at = DECK.indexOf('First slide') + 'First slide'.length;
  const both = [{ start: at, end: at, text: ' both' }];
  const closed = await call('hello', { name: 'Ann' });
  const next = await call('hello', { name: '', person: closed.person, retire: [closed.token] });
  assert.equal((await call('op', { token: next.token, seq: 1, base: next.v, patches: both })).ok, true);
  const late = await call('op', { token: closed.token, seq: 1, base: closed.v, patches: both });
  assert.deepEqual({ ok: late.ok, reason: late.reason }, { ok: false, reason: 'unknown' });
  assert.equal((await raw(edit.port, 'GET', `${edit.base}.session/events?token=${closed.token}&since=${closed.v}`)).status, 404);
  const last = await call('hello', { name: '', person: closed.person, token: next.token });
  assert.equal(last.text.split(' both').length - 1, 1);
});

test('a hello retires at most 16 tokens', { timeout: 90_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const call = async (route, body) => (await post(edit.port, `${edit.base}.session/${route}`, body)).json();
  const pages = [];
  for (let i = 1; i <= 17; i++) pages.push(await call('hello', { name: `Page ${i}` }));
  const junk = Array.from({ length: 983 }, (_, i) => `${'x'.repeat(22)}${i}`);
  await call('hello', { name: 'Next', retire: [...pages.map((p) => p.token), ...junk] });
  const answers = [];
  for (const [i, p] of pages.entries()) answers.push((await call('op', { token: p.token, seq: 1, base: p.v, patches: [{ start: 0, end: 0, text: `<!-- ${i} -->` }] })).reason ?? 'ok');
  assert.deepEqual(answers, [...Array(16).fill('unknown'), 'ok']);
});

test('a hello that names the client id of another page, or a value that is not a token, in retire does not stop this page', { timeout: 90_000 }, async (t) => {
  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  t.after(() => stopEdit(edit));
  const call = async (route, body) => (await post(edit.port, `${edit.base}.session/${route}`, body)).json();
  const ann = await call('hello', { name: 'Ann' });
  const gus = await call('hello', { name: 'Gus', retire: [ann.client, ann.person, 'not a token', 42, null, { token: ann.client }] });
  assert.ok(gus.token);
  assert.ok((await call('hello', { name: 'Hal', retire: ann.client })).token);
  assert.ok((await call('hello', { name: 'Ivy', retire: 42 })).token);
  const op = await call('op', { token: ann.token, seq: 1, base: ann.v, patches: [{ start: 0, end: 0, text: '<!-- Ann -->' }] });
  assert.equal(op.ok, true);
});
