import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { launch } from '../scripts/chrome.mjs';
import { openProject } from '../theme/edit.mjs';
import { frame, front } from './helpers/apply.mjs';
import { C, clean, converge, open, show, TALK } from './helpers/client.mjs';
import { managed } from './helpers/managed.mjs';
import { encodePng } from './helpers/png.mjs';

const BLOCKS = ['.###.', '#...#', '##.##', '.....', '#.#.#'];
const block = (size) => (x, y) => BLOCKS[Math.floor((y / size) * 6 - 0.5)]?.[Math.floor((x / size) * 6 - 0.5)] === '#';
const pattern = (size) => encodePng(size, size, (x, y) => (block(size)(x, y) ? [216, 180, 88, 255] : [240, 240, 240, 255]));
const PICTURES = {
  hill: encodePng(88, 88, (x, y) => (y > 44 + 14 * Math.sin(x / 12) ? [60, 110, 113, 255] : [247, 201, 160, 255])),
  moon: encodePng(88, 88, (x, y) => (Math.hypot(x - 44, y - 44) < 24 ? [243, 186, 115, 255] : [27, 31, 75, 255])),
  pattern: pattern(420),
  resized: pattern(88),
  plain: encodePng(88, 88, () => [93, 86, 100, 255]),
  clear: encodePng(88, 88, (x, y) => (Math.hypot(x - 44, y - 44) < 24 ? [20, 20, 20, 255] : [0, 0, 0, 0])),
};

const PANE = '.beeson-edit-inspector .panel.comments';
const BAR = (name) => `[...document.querySelectorAll('.beeson-session-avatar')].find((n) => n.getAttribute('aria-label')?.split(/[ ,]/)[0] === '${name}')`;
const DOT = (name) => `document.querySelector('.beeson-edit-nav .beeson-session-dots i[aria-label="${name}"]')`;
const COMMENT = (name) => `[...document.querySelectorAll('${PANE} .item')].find((n) => n.querySelector('.who').textContent === '${name}')?.querySelector('.avatar')`;
const PLACES = `[...document.querySelectorAll('.beeson-edit-titlebar *, .beeson-edit-nav .row *, ${PANE} *')].filter((n) => n.getClientRects().length && !n.closest('.slides, svg')).map((n) => { const r = n.getBoundingClientRect(); return [n.className || n.localName, r.left, r.top, r.width, r.height].join(' '); })`;
const LOOK = (mark) => `(() => {
  const n = ${mark};
  const s = getComputedStyle(n);
  const r = n.getBoundingClientRect();
  const probe = document.createElement('i');
  probe.style.color = 'var(--tone)';
  n.append(probe);
  const tone = getComputedStyle(probe).color;
  probe.remove();
  return { w: r.width, h: r.height, picture: s.backgroundImage.startsWith('url('), letters: s.color === 'rgba(0, 0, 0, 0)' ? '' : n.textContent, filled: s.backgroundColor === tone, rings: s.boxShadow.replaceAll(tone, 'tone'), outline: s.outlineStyle === 'none' ? 'none' : s.outlineColor.replace(tone, 'tone') };
})()`;

async function pictures(t) {
  const asked = [];
  const waiting = new Map();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const name = url.pathname.slice(1);
    asked.push(`${name} ${url.searchParams.get('s')}`);
    await waiting.get(name)?.promise;
    res.writeHead(PICTURES[name] ? 200 : 404, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'image/png', 'Cache-Control': 'max-age=300' });
    res.end(PICTURES[name]);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    asked,
    hold: (...names) => names.forEach((name) => waiting.set(name, Promise.withResolvers())),
    release: (...names) => names.forEach((name) => waiting.get(name).resolve()),
    of: (name) => `http://127.0.0.1:${server.address().port}/${name}?v=4`,
  };
}

const post = (page, text) => page.evaluate(`(async () => {
  const c = ${C};
  const at = c.base.text.indexOf('<section');
  await c.transport.post('comments', { token: c.token, anchor: null, slide: { start: at, end: c.base.text.indexOf('>', at) + 1 }, base: c.base.v, text: ${JSON.stringify(text)}, mentions: [] });
})()`);

const seen = (page, names) => page.waitFor(`${JSON.stringify(names)}.every((url) => performance.getEntriesByType('resource').some((e) => e.name.includes('/' + url + '?')))`);

for (const [width, height] of [[1280, 800], [390, 844]]) {
  test(`at ${width} px, the pictures of people appear in the title bar, on a thumbnail, and in the comments, and nothing else is moved`, { timeout: 240_000 }, async (t) => {
    const from = await pictures(t);
    from.hold('hill', 'moon', 'pattern', 'missing');
    const people = {
      ann: { userId: 'ann', name: 'Ann', avatarUrl: from.of('moon') },
      ben: { userId: 'ben', name: 'Ben', avatarUrl: from.of('hill') },
      cal: { userId: 'cal', name: 'Cal', avatarUrl: from.of('pattern') },
      dee: { userId: 'dee', name: 'Dee', avatarUrl: from.of('missing') },
      eve: { userId: 'eve', name: 'Eve' },
    };
    const server = await managed(t, TALK, { people });
    const browser = await launch({ offline: false });
    t.after(() => browser.close());
    const ann = await open(browser, server.editAs('ann'), { width, height, mobile: width < 600 });
    const others = [];
    for (const id of ['ben', 'cal', 'dee', 'eve']) others.push(await open(browser, server.editAs(id)));
    const pages = [ann, ...others];
    await converge(server, pages);
    for (const page of others) await post(page, 'A comment');
    await post(ann, 'A comment');
    for (const page of others) await show(page, 'Two');
    await show(others[3], 'One');
    const narrow = width < 600;
    const visit = async (pane, ready) => {
      await front(ann);
      if (!(await ann.evaluate(`window.BeesonEditor.state('${pane}').checked`))) await ann.evaluate(`window.BeesonEditor.exec('${pane}')`);
      await ann.waitFor(ready);
      await new Promise((done) => setTimeout(done, narrow ? 400 : 0));
      await frame(ann);
    };
    const NAMES = ['Ann', 'Ben', 'Cal', 'Dee', 'Eve'];
    const survey = async () => {
      const look = async (mark, names) => Object.fromEntries(await Promise.all(names.map(async (name) => {
        const got = await ann.evaluate(LOOK(mark(name)));
        return [name, got.rings.endsWith(' 0px 0px 0px 0px') ? { ...got, rings: 'none' } : got];
      })));
      await visit('view.navigator', `document.querySelectorAll('.beeson-edit-nav .beeson-session-dots i:not(.more)').length === 4`);
      const places = [await ann.evaluate(PLACES)];
      const dots = await look(DOT, NAMES.slice(1));
      const bar = await look(BAR, narrow ? NAMES.slice(0, 3) : NAMES);
      await visit('view.comments', `document.querySelectorAll('${PANE} article').length === 5 && ${COMMENT('Ann')}.getClientRects().length === 1`);
      places.push(await ann.evaluate(PLACES));
      return { places, dots, bar, comments: await look(COMMENT, NAMES) };
    };
    const mark = (size, letters, rings, outline = 'none') => ({ w: size, h: size, picture: !letters, letters, filled: !!letters, rings, outline });
    const agree = (got, letters, when) => {
      for (const [name, text] of Object.entries(letters)) {
        if (name !== 'Ann') assert.deepEqual(got.dots[name], mark(16, text, 'tone 0px 0px 0px 1.5px'), `${name} on a thumbnail ${when}`);
        assert.deepEqual(got.comments[name], mark(22, text, 'none', 'tone'), `${name} in the comments ${when}`);
        if (!got.bar[name]) continue;
        const { rings, ...circle } = got.bar[name];
        const { rings: _, ...want } = mark(22, text);
        assert.deepEqual(circle, want, `${name} in the title bar ${when}`);
        if (name === 'Ann') assert.match(rings, /^rgb\([\d, ]+\) 0px 0px 0px 1\.5px, tone 0px 0px 0px 3px$/);
        else assert.equal(rings, text ? 'none' : 'tone 0px 0px 0px 2px', `${name} in the title bar ${when}`);
      }
    };

    await survey();
    const before = await survey();
    assert.ok(before.places.every((list) => list.length > 20), before.places.map((list) => list.length).join());
    agree(before, { Ann: 'AN', Ben: 'BE', Cal: 'CA', Dee: 'DE', Eve: 'EV' }, 'while the pictures are loading');

    from.release('hill', 'moon');
    await ann.waitFor(`${LOOK(BAR('Ben'))}.picture && ${LOOK(BAR('Ann'))}.picture`);
    const appeared = await survey();
    agree(appeared, { Ann: '', Ben: '', Cal: 'CA', Dee: 'DE', Eve: 'EV' }, 'after two pictures appeared');
    assert.deepEqual(appeared.places, before.places, 'nothing is moved when the pictures appear');

    from.release('pattern', 'missing');
    await seen(ann, ['pattern', 'missing']);
    await new Promise((done) => setTimeout(done, 300));
    const failed = await survey();
    agree(failed, { Ann: '', Ben: '', Cal: 'CA', Dee: 'DE', Eve: 'EV' }, 'after a pattern and a failure');
    assert.deepEqual(failed.places, before.places, 'nothing is moved when a picture fails to load');

    const asked = await ann.evaluate(`performance.getEntriesByType('resource').filter((e) => e.name.startsWith('${from.of('').split('?')[0]}')).map((e) => new URL(e.name).pathname + new URL(e.name).search).sort()`);
    assert.deepEqual(asked, ['/hill?v=4&s=88', '/missing?v=4&s=88', '/moon?v=4&s=88', '/pattern?v=4&s=88'], 'each picture is loaded once');

    await others[0].close();
    await ann.waitFor(`!${BAR('Ben')}`, 60_000);
    assert.equal(await ann.evaluate(`${LOOK(COMMENT('Ben'))}.picture`), true, 'the picture of a person who left stays on their comments');
    for (const page of [ann, ...others.slice(1)]) clean(page, [/status of 404/]);
  });
}

test('the pattern of squares is told from an uploaded picture in each size, and from a picture of one color', { timeout: 120_000 }, async (t) => {
  const from = await pictures(t);
  const server = await managed(t, TALK);
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, server.edit);
  const names = ['pattern', 'resized', 'plain', 'clear'];
  await page.evaluate(`(() => {
    const c = ${C};
    const more = ${JSON.stringify(names.map((name, i) => ({ client: name, person: name.padEnd(22, '_'), name, color: i, host: false })))};
    const urls = ${JSON.stringify(names.map(from.of))};
    const known = c.known;
    const people = c.people;
    Object.defineProperty(c, 'known', { configurable: true, get: () => [...known, ...more.map((p, i) => ({ person: p.person, name: p.name, color: p.color, avatarUrl: urls[i] }))], set() {} });
    Object.defineProperty(c, 'people', { configurable: true, get: () => [...people, ...more], set() {} });
    c.emit('people');
    c.emit('known');
  })()`);
  await page.waitFor(`${LOOK(BAR('plain'))}.picture && ${LOOK(BAR('clear'))}.picture`);
  await seen(page, names);
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual(await page.evaluate(`[${names.map((name) => `${LOOK(BAR(name))}.picture`)}]`), [false, false, true, true]);
  clean(page);
});

test('the initials stay where a browser changes the pixels that are read from a canvas', { timeout: 120_000 }, async (t) => {
  const from = await pictures(t);
  const server = await managed(t, TALK, { people: { ann: { userId: 'ann', name: 'Ann', avatarUrl: from.of('pattern') } } });
  const browser = await launch({ offline: false });
  t.after(() => browser.close());
  const page = await open(browser, server.editAs('ann'), {
    script: `const read = CanvasRenderingContext2D.prototype.getImageData;
      CanvasRenderingContext2D.prototype.getImageData = function (...at) { const got = read.apply(this, at); crypto.getRandomValues(got.data); return got; };`,
  });
  await seen(page, ['pattern']);
  await new Promise((done) => setTimeout(done, 300));
  assert.deepEqual((({ picture, letters }) => [picture, letters])(await page.evaluate(LOOK(BAR('Ann')))), [false, 'AN']);
  clean(page);
});

test('the picture of a person is kept with their name between two sessions of a talk', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'slides-pictures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'index.html'), TALK);
  const start = () => openProject({ root, managed: true, overlays: { theme: resolve('theme'), brand: resolve('brand') } });
  const hello = async (session, avatarUrl) => {
    const body = Buffer.from(JSON.stringify({ name: '' }));
    const request = { method: 'POST', path: '/p/1/.session/hello', query: '', headers: { 'content-type': 'application/json' }, body, direct: true };
    const answer = await session.handle(request, '.session/hello', { userId: 'ann', name: 'Ann', role: 'owner', avatarUrl, direct: true });
    return JSON.parse(answer.body).known.map((p) => p.avatarUrl);
  };
  const first = start();
  assert.deepEqual(await hello(first, 'https://a/one'), ['https://a/one']);
  assert.deepEqual(await hello(first, 'https://a/two'), ['https://a/two']);
  await first.close();
  const second = start();
  assert.deepEqual(second.people.known().map((p) => p.avatarUrl), ['https://a/two']);
  assert.deepEqual(await hello(second, undefined), ['https://a/two']);
  await second.close();
});
